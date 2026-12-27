# Clave Cloud — Phase 3.1 · Migration locale du coffre v6

Le 25 décembre 2026. Ce rapport complète [l’audit de résolution automatique](phase-3-1-resolution-automatique-et-persistance.md). Le périmètre couvre le stockage local, les versions et la fusion de documents complets. Aucun service distant, enrôlement ou échange de clés n’a été activé.

## 1. Architecture du document

Le chemin courant du profil est `passwords.json.v6.clave`. Le [magasin Rust](../src-tauri/src/store.rs) ouvre ce document pour les écritures métier, les modifications de l’extension, les imports, les restaurations et les rotations. Une création neuve écrit directement la v6. Le cache des vérifications de fuites conserve son ancien emplacement indépendant.

| Format du coffre | Enveloppes et données | Versionnement |
| --- | --- | --- |
| v4 | Bloc scellé dans `passwords.json`, accès dans `auth.json` ou, après une configuration interrompue, `auth.pending` | Certaines fiches n’ont pas encore de filiation. La purge peut effacer toute trace de leur existence. |
| v5 | En-tête et bloc scellé dans `passwords.json`, génération, biométrie éventuelle, numéro de kit facultatif | Même état métier qu’en v4. La génération concerne les clés. |
| v6 | Un fichier à en-tête authentifié, une charge chiffrée, une publication atomique | Identité du coffre, auteur local, vecteur, registres par propriété, liens, incarnations, suppressions et purges. |

Le [sérialiseur](../src-tauri/src/store/rotation.rs) produit un objet JSON avec `header` et `payload`. L’en-tête contient le format, la version 6, le chiffre, la génération, l’enveloppe maître, la récupération facultative, la biométrie éventuelle, le numéro de kit s’il existe et, si nécessaire, `legacy_access`. La sérialisation de cet en-tête est authentifiée comme donnée associée. La charge en base64 contient le nonce frais de 12 octets et le résultat AES-256-GCM. Les modèles refusent les champs inconnus pour éviter une réécriture silencieusement incomplète.

Sous chiffrement, `VaultState` conserve les collections déjà utilisées par Clave.

- `categories` contient les accès actifs dans leur ordre local, y compris les espaces vides. `tags` et `tag_colors` conservent le catalogue et les choix explicites de couleur.
- `history` contient les versions existantes, chacune avec un identifiant de version, une action, sa catégorie, sa date, son index de présentation et la fiche historique.
- `trash` contient les fiches retirées et leur groupe éventuel. `trashed_categories` représente aussi les catégories supprimées sans accès.
- `causal` contient l’[index des versions](../src-tauri/src/store/causal.rs). Il est obligatoire en v6. Les valeurs courantes des secrets restent dans les collections métier. Les marqueurs ne contiennent ni mot de passe, ni graine TOTP, ni note.

Le fichier de verrou `passwords.json.v6.clave.lock` porte un témoin de publication d’un octet. Il sert à sérialiser les écrivains locaux et à détecter une destination disparue. Le témoin de génération des rotations reste distinct. Aucun de ces fichiers ne contient les anciennes versions ou les données de la corbeille.

## 2. Migration, sauvegarde et reprise

La [migration](../src-tauri/src/store/rotation/migration.rs) se fait à l’ouverture authentifiée. La version extérieure et le chemin doivent correspondre.

1. Déverrouiller avec le mécanisme existant, prendre le verrou du profil et recontrôler l’enveloppe utilisée. En v4, vérifier que la clé ouvre réellement le bloc associé. En v5, authentifier le bloc avec son en-tête. Contrôler les bornes, la structure des enveloppes et les paramètres de dérivation.
2. Protéger les sources pendant le basculement. Sous Windows, les poignées interdisent leur ouverture concurrente en écriture et leur remplacement. Sous Unix le verrou est coopératif. Les autres instances doivent être fermées, en particulier les anciens programmes qui ignorent le verrou.
3. Sauvegarder les octets originaux déjà chiffrés, synchroniser puis relire et comparer intégralement chaque copie. Une archive existante identique permet de reprendre. Une copie différente bloque l’opération sans écrasement. Une ancienne source en clair passe d’abord par la protection historique, sans archivage en clair.
4. Reprendre les filiations connues, compléter celles qui manquent et attribuer des identifiants aux versions historiques. Utiliser les associations vérifiables de l’ancien magasin. Refuser les doublons d’identité active et les rattachements ambigus à plusieurs éléments de corbeille. Une version détachée sans association vérifiable garde une identité distincte. Un groupe déjà identifié conserve son identifiant.
5. Initialiser un état causal commun aux données observées. Enregistrer les suppressions connues **avant** de retirer les éléments expirés. Une ancienne action de suppression dans l’historique ne masque pas un accès actif. Aucune chronologie n’est déduite des dates des fiches.
6. Reprendre la clé de contenu et les accès vérifiés. Écrire un temporaire privé voisin, synchroniser, relire les octets, déchiffrer et comparer tout l’état attendu. Vérifier de nouveau la source et la session. Le dépôt de la première v6 refuse d’écraser une destination existante.
7. Publier sur le même volume, avec écriture synchrone sous Windows et synchronisation du répertoire sous Unix. Relire le document publié avant de retirer les anciens points d’entrée. Écrire le témoin et remplacer les anciens fichiers reconnus par des marqueurs incompatibles. Une enveloppe provisoire correspondante est retirée. Une ancienne copie divergente est préservée.

Avant le point de publication, la source est la référence et une nouvelle ouverture peut reprendre le travail. Dès que la v6 existe, elle est prioritaire, y compris si le nettoyage est inachevé. Une v6 illisible, une discordance de version ou une absence après écriture du témoin bloque l’ouverture. Aucun repli automatique sur une image ancienne ou un coffre vide. Un temporaire abandonné après arrêt brutal peut subsister sous forme chiffrée. Il ne devient jamais la source par simple présence.

Les modifications ordinaires relisent la révision du disque sous verrou. Un état local dépassé est refusé. Données et versions sont chiffrées, synchronisées, relues et comparées avant le remplacement. Une erreur de durabilité après publication impose une vérification à la réouverture. Elle ne justifie pas de remettre une version antérieure en place.

### Fichiers à conserver et restauration de secours

| Origine | Archive de migration dans le dossier du profil |
| --- | --- |
| v4 | `passwords.json.pre-v6.clave-backup` **et** `auth.json.pre-v6.clave-backup`, même pour une enveloppe provenant de `auth.pending` |
| v5 | `passwords.json.pre-v6.clave-backup`, qui inclut ses enveloppes |

Pour retrouver l’état d’avant migration, fermer Clave, préserver le profil complet et travailler dans un **profil séparé et vierge**. Copier les archives sous les noms d’origine `passwords.json` et, en v4, `auth.json`. Ouvrir cette copie avec les moyens d’accès de l’époque. La nouvelle version effectue une nouvelle migration indépendante. Cette procédure a été testée sur des profils fictifs. L’archive reste sensible et utilisable avec les anciens accès même après une rotation du coffre courant. Elle doit être protégée comme le coffre.

Une ancienne application ne connaît ni le chemin courant ni le format extérieur. Réécrire son ancien emplacement ne remplace pas le document v6. Le retour à une application v4/v5 n’est envisageable que sur une copie de l’ancien état, sans les changements postérieurs, les versions causales et les nouvelles preuves de suppression. Il n’existe pas de conversion inverse sans perte. Aucun ancien exécutable distribué n’a été lancé sur un profil utilisateur.

## 3. Versions causales et résolution automatique

Chaque espace `space` est indépendant de la génération des clés. L’auteur local `author` est un identifiant aléatoire de 128 bits en hexadécimal. Un document ouvert dans un profil vierge sans témoin reçoit un nouvel auteur. Une opération est le couple auteur et compteur. Le compteur commence à 1. Un lot local reçoit un événement commun portant le vecteur des préfixes observés `seen`. Cette progression n’est effective qu’avec la publication. Le dépassement d’un compteur ou d’un rang échoue.

Un registre contient l’événement retenu, son rang, le maximum rencontré, les suppressions maximales par auteur et la dernière preuve de retrait. Sur un même chemin, le nouveau rang vaut le maximum observé plus un. Les autres champs ne le font pas avancer. Un successeur causal dépasse donc la valeur qu’il a observée. La [fusion](../src-tauri/src/store/causal/merge.rs) réunit les vecteurs par maximum, écarte les valeurs qui n’ont pas observé toutes les suppressions et compare les candidats admissibles par rang, puis auteur, puis compteur. Elle conserve le maximum, même si une suppression écarte un candidat de rang supérieur. L’heure de l’ordinateur ne départage aucune valeur.

Le périmètre correspond au modèle réel. Le nom, l’identifiant ou e-mail, le mot de passe, le site, les notes, la graine TOTP, l’icône, le favori, la création, la modification, la dernière consultation et l’appartenance à une catégorie ont des chemins séparés. Une icône dépend du site auquel elle appartenait. Une modification de site concurrente à celle d’un secret suspend son utilisation par le remplissage navigateur et bureau. Un changement de nom, la couleur et les liens d’étiquettes suivent des identifiants de catalogue. Les homonymes reçoivent un suffixe déterministe. Une union peut conserver plus de douze liens. La limite de douze reste celle de la saisie ordinaire.

Le modèle actuel ne comporte ni collection de champs personnalisés ni bloc d’identité personnelle séparé. Les essais théoriques de ces objets dans le banc de l’audit n’en font pas des propriétés du produit. La projection Rust déstructure exhaustivement la fiche. Un futur champ devra recevoir une règle explicite.

### Deux chemins de service

- Le [service d’édition](../src-tauri/src/store/edit.rs) appelé par `modifier` contrôle les références de session et la base immédiate du brouillon. Une écriture de l’extension et une saisie sur le même poste ne constituent pas deux appareils. En cas de divergence locale, la propriété déjà enregistrée est conservée et les changements indépendants du brouillon sont appliqués. La vue ne reçoit aucune variante ni liste de choix. Une origine incertaine, une filiation ambiguë ou une base périmée sans preuve reste refusée. Le brouillon reste ouvert.
- `PasswordStore::merge_snapshot` est un service Rust compilé hors tests qui déchiffre, fusionne puis republie un document v6 complet de même espace, même clé et même génération. Il ne prend pas l’identité de l’écrivain distant. La réinjection d’un préfixe déjà connu ne provoque aucune écriture. Ce service est exercé avec des fichiers synthétiques. Aucun transport automatique ni commande d’import de répliques n’est connecté à l’application.

La représentation de reprise est un instantané complet. Aucune livraison partielle ou file de paquets réseau n’est acceptée. Une fusion ne fabrique pas une nouvelle saisie locale. La fusion volontaire de deux doublons de filiations distinctes reste une opération métier séparée avec ses règles historiques.

## 4. Historique, Corbeille et marqueurs

Les composants [ActivityList](../src/components/vault/ActivityList.jsx) et [TrashRow](../src/components/vault/TrashRow.jsx), leurs emplacements, textes et confirmations sont conservés. Les commandes de chargement, de restauration et de purge ont gardé leur contrat. La [projection IPC](../src-tauri/src/vault_view.rs) limite les informations affichées au nom, à la catégorie, à la date et aux références nécessaires aux actions.

**Historique.** Une édition enregistre la version remplacée. Une restauration suit la filiation au lieu de faire confiance à un ancien index. Elle archive aussi la valeur qu’elle remplace, puis enregistre la restauration. Les chemins modifiés reçoivent une nouvelle version. Si la même fiche se trouve dans la corbeille, sa restauration depuis l’historique retire cet élément du groupe éventuel. Restaurer à nouveau une suppression déjà rétablie ne crée pas de doublon. Une version intermédiaire reste accessible.

**Corbeille.** La suppression retire l’accès actif et conserve la fiche chiffrée, sa filiation et le marqueur de retrait. La suppression d’une catégorie couvre ses membres observés dans la même écriture. Un accès concurrent inconnu de ce lot rejoint un espace de repli. La restauration d’une catégorie vide, celle d’un seul membre, puis celle du reste du groupe, conservent leur comportement. Une restauration explicite doit avoir vu toutes les suppressions. Elle ouvre une nouvelle incarnation de la fiche. Une modification tardive d’une incarnation antérieure ne peut pas modifier la nouvelle.

**Suppression définitive.** La suppression individuelle ou groupée et le vidage manuel retirent le contenu de la corbeille et toutes les versions d’historique associées aux filiations purgées. L’index conserve les seuls identifiants et preuves de purge. Les groupes retirés ont également des marqueurs. Ces preuves sont conservées sans expiration automatique. L’expiration ordinaire à 30 jours retire le contenu de la corbeille et conserve l’historique selon les règles antérieures. Le délai dépend toujours de la date locale. Ce délai ne sert pas à départager les secrets.

**Exports et imports.** Les sauvegardes métier gardent leur numérotation propre, indépendante de la v6. Les lecteurs antérieurs restent disponibles. Les exports contiennent les accès actifs et le catalogue compatible. Ils n’incluent ni historique, ni corbeille, ni vecteurs. L’import explicite et confirmé d’une sauvegarde peut recréer une copie d’un ancien accès sous une nouvelle filiation. Il ne réactive pas la filiation purgée. Une purge du document courant n’efface ni les copies externes, ni les archives de migration, ni les anciens blocs physiques du support. Une fiche déjà définitivement détruite avant migration sans copie restante ne peut pas être reconstituée.

## 5. Protection des accès

Les mécanismes existants sont conservés, notamment AES-256-GCM et Argon2id v19 avec 65 536 Kio, 3 passes, parallélisme 4 et sortie de 32 octets. L’ouverture historique PBKDF2 reste limitée aux formats anciens compatibles. L’enveloppe v4 conserve la compatibilité des anciens accès biométriques jusqu’à la rotation. La v5 garde sa génération, son contexte biométrique historique et l’éventuel numéro de kit. Aucun numéro n’est inventé.

Le code de secours reste un seul secret de 160 bits, huit groupes Base32. Le PDF initial présente les deux moitiés de quatre groupes. Le générateur Rust du kit de remplacement conserve sa présentation antérieure sur une ligne. Les deux moitiés sont nécessaires. Le maître local et les mécanismes OTP et TOTP du compte Cloud restent indépendants. Les tests de compte emploient des transports simulés. Aucune modification Supabase, Resend ou Cloudflare, aucun appareil enregistré, aucun commit et aucun push.

## 6. Vérifications réalisées

Tests sous Windows, sur des données fictives. Les opérations de migration ont utilisé des répertoires temporaires et de vrais fichiers chiffrés. Le chemin temporaire isolé a d’abord dépassé la limite de l’éditeur de liens Windows. La compilation Rust a donc utilisé une copie dans le répertoire temporaire court de Windows, avec Cargo hors ligne et la configuration de publication Cloud désactivée. Les empreintes des 65 fichiers comparés, sources Rust, manifestes, script de compilation et configuration Tauri, correspondent au dépôt.

| Contrôle | Résultat observé |
| --- | --- |
| `pnpm check --offline --locked -- --test-threads=6` | 293 réussis, 0 échec, 5 ignorés existants. Compilation de la bibliothèque, du binaire de test et exécution des tests de documentation. |
| `cargo build --offline --locked --manifest-path src-tauri/Cargo.toml` | Compilation de l’application de bureau en profil de développement réussie. Aucun lancement sur le profil utilisateur, aucune production d’installateur. |
| [Tests du moteur v6](../src-tauri/src/store/causal/tests.rs) | 10 réussis dans la suite Rust. Les 120 permutations de cinq états complets sont vérifiées dans un même test, avec sérialisation, relecture et double livraison. |
| [Tests de migration](../src-tauri/src/store/rotation/migration/tests.rs) | 5 réussis dans la suite Rust. Les deux formats, les enveloppes d’accès, les archives et les interruptions sont couverts. |
| `pnpm test:unit` | 116 réussis sur 116. |
| `python -B tests/test_tauri_static_app.py` | 9 réussis sur 9. |
| `pnpm web:build` | Réussite en répertoire temporaire. Vite signale des fichiers JavaScript de plus de 500 Kio après minification. |
| Playwright ciblé, sous Vite | 6 réussites sur 6 lors de la répétition séquentielle des deux scénarios intermittents, trois fois chacun, sans modification des délais ni des assertions. |
| `pnpm test:e2e` intégral sous Vite | **170 réussis sur 170** en 4,4 minutes avec trois processus parallèles. La configuration temporaire reprend celle du projet et place la compilation et les résultats hors du dépôt. |
| `rustfmt --check` ciblé et `git diff --check` | Réussite sur les modules vérifiés et les modifications suivies. |

Le premier passage Rust en cours de développement comptait 16 échecs. Plusieurs scénarios construisaient leur « ancien coffre » avec le constructeur courant, attendaient le format v4 au chemin historique ou exigeaient l’ancien choix manuel. Les données de départ et les assertions ont été adaptées au changement de contrat. Les échecs de publication, de corruption et de réouverture restent testés. Aucun test supplémentaire n’a été ignoré. Les cinq exceptions natives préexistantes concernent le trousseau, la reprise OTP Windows, le presse-papiers Windows, Windows Hello et WebView2.

La première suite Playwright terminée a réussi 169 scénarios sur 169. Après ajout du scénario de purge individuelle et groupée, deux passages sur serveur statique temporaire ont chacun donné 169 réussites sur 170. Le premier dépassement de délai concernait l’inscription simulée pendant la préparation du formulaire. Le second s’est produit en attendant le chargement du coffre, avant les assertions sur le focus de la palette. Le premier scénario a également échoué deux fois sur trois en répétition parallèle. Les relances séquentielles ont réussi. Ces observations indiquent une sensibilité aux conditions d’exécution, sans établir sa cause.

### Ce que les essais démontrent

- **Accès au coffre** — migration v4 avec enveloppe indépendante ou provisoire, v5 avec ou sans numéro de kit, réouverture sans nouvelle migration, première ouverture par maître, clé biométrique synthétique ou récupération, rotation, anciens exports et restauration des archives complètes dans un profil vierge.
- **État métier** — contrôle des propriétés réelles, notes et TOTP inclus, couleurs, catégories vides, groupes supprimés, versions historiques, copies jumelles et conservation des identités. L’historique avant et après restauration reste accessible. La suppression globale exclut la filiation purgée des états actifs, de l’historique et de la corbeille.
- **Résolution** — édition simultanée d’une fiche par l’extension et le formulaire, modifications indépendantes, concurrence sur une même propriété, dates inversées, rejeu, réouverture, homonymes, union de 22 liens, retrait de valeur, nouvelle saisie, suppression de catégorie concurrente à une création, double suppression, restauration partielle puis complète, garde d’origine pour le remplissage et rejet d’un écrivain périmé.
- **Résistance aux pannes** — retours d’erreur avant publication, erreur simulée de type disque plein, temporaire tronqué, enveloppe et archive endommagées, réécriture de l’ancien chemin, destination absente ou corrompue. Des sous-processus s’arrêtent réellement après la sauvegarde, à mi-écriture, après la publication et de part et d’autre du remplacement pour une restauration d’historique, une restauration de corbeille et une purge. La reprise relit le disque sans session héritée.
- **Présentation** — les [parcours de modification](../tests/e2e/features.spec.js) contrôlent le retrait du choix manuel en thèmes clair et sombre. Les [parcours de navigation](../tests/e2e/vaultNavigation.spec.js) contrôlent la restauration individuelle puis groupée, les catégories vides et les appuis maintenus distincts pour une purge individuelle puis celle du groupe. Les [parcours existants](../tests/e2e/workflows.spec.js) contrôlent aussi les deux onglets et le maintien nécessaire au vidage. Playwright utilise le pont Tauri simulé. La persistance réelle est testée séparément en Rust.

## 7. Limites de validation

1. **Filiations historiques ambiguës.** Si plusieurs anciennes fiches supprimées sans identifiant partagent la même catégorie et le même instant de création, certaines versions détachées ne peuvent pas leur être attribuées de manière certaine. La migration refuse ce cas en préservant la source. Une réparation qui devinerait la filiation pourrait faire purger les secrets d’un voisin. L’essai `ambiguous_legacy_purge_is_transactional` reproduit le refus. Cette exception empêche de garantir une ouverture automatique de tous les anciens profils possibles.
2. **Intégrité de la v4.** L’enveloppe séparée n’était pas liée dans son ensemble au bloc par les données associées de la v4. Le moyen d’accès présenté est testé et le format des autres emplacements est vérifié. Seul l’emploi effectif d’un autre moyen d’accès peut démontrer qu’il déverrouille le coffre. Une archive de migration déjà présente mais différente doit être conservée et examinée séparément.
3. **Répliques.** Le rapprochement exige des documents complets valides d’origine commune. Deux conversions indépendantes d’anciens coffres n’établissent pas cette origine. L’index ne constitue ni une preuve cryptographique de l’identité d’un appareil ni un journal exhaustif des opérations compactées. La copie intégrale d’un profil avec son témoin ou la restauration de tout le disque à une date passée ne permet pas de prouver localement la continuité d’un auteur. Aucun mécanisme réseau n’intervient.
4. **Ressources et durabilité.** Les limites restent de 256 Mio pour le document encodé, 16 Kio pour l’authentification et 32 Mio pour un import métier. Les versions et marqueurs augmentent la taille. L’écriture vérifiée manipule plusieurs représentations en mémoire. Les très grands coffres proches du plafond n’ont pas été mesurés. Un dépassement refuse la publication. Le disque n’a pas été rempli physiquement. Les essais ne reproduisent pas une perte d’alimentation, une défaillance matérielle ou un système de fichiers réseau.
5. **Plateformes.** Les tests de migration et de verrouillage ont tourné sous Windows. Les chemins macOS et Linux n’ont pas été exécutés. La biométrie réelle et le rendu dans une WebView native ne sont pas validés par les simulations. Cargo signale du code sans appelant dans le binaire, dont le point d’entrée de fusion d’instantanés réservé au futur transport. Le formulaire local utilise déjà l’arbitrage automatique.
6. **Protection des anciennes versions.** Les sondes vérifient les formats, les marqueurs, la protection des fichiers et l’indépendance des chemins. Un ancien programme peut encore écrire à son ancien emplacement après le basculement. Une copie divergente ne rejoint jamais automatiquement la v6. Un processus disposant des droits de modification du profil entier peut endommager les fichiers par d’autres moyens.

## 8. Validation de la phase 3.1

**Le périmètre local est validé sous Windows pour les profils v4 et v5 testés dont les identités sont déterminables. La clôture sans réserve de la phase 3.1 reste en suspens.** Les tests ont vérifié l’ouverture et la récupération après migration, la fusion des propriétés, le rejet des anciennes copies, la conservation de l’historique, les restaurations sans doublon et la purge des entrées et catégories concernées. L’interface existante exerce ces actions via les mêmes commandes.

Le cas bloquant est celui des anciennes versions impossibles à rattacher avec certitude à une fiche supprimée. Le refus protège les données, conformément à l’audit. Pour un profil concerné, conserver les originaux et la sauvegarde. Il faudrait une source supplémentaire établissant les identités pour garantir le rattachement de chaque version. Une attribution arbitraire pourrait rendre une purge irréversible sur la mauvaise fiche.

Les tests ne valent pas qualification sur toutes les plateformes ni sur toutes les tailles de coffre. Les validations natives restantes et les limites de reprise sont décrites en section 7. L’arbitrage local fonctionne dans l’application. La fusion de deux documents est disponible dans le service Rust et testée isolément. Aucun échange entre appareils n’est actif. La phase 3.2 n’a pas été commencée.
