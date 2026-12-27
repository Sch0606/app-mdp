# Clave Cloud — Phase 3.1 · Résolution automatique et persistance

**25 décembre 2026 · Temps A terminé. Temps B en attente d’approbation.**

Je recommande de publier les données et leur état causal dans **un seul document chiffré versionné**, avec une migration locale depuis v4 et v5. La version proposée est **v6 du coffre**. La numérotation des sauvegardes est indépendante. L’arbitrage automatique permet de se passer de copies durables de tous les secrets concurrents. Il faut toujours conserver la preuve qu’une modification ou une suppression a eu lieu.

**Preuve du blocage.** Sur chacun des deux formats, j’ai créé une catégorie vide, ajouté une fiche sans étiquette, exporté une sauvegarde, supprimé la fiche, vidé la corbeille et rouvert le coffre. L’état métier déchiffré était identique à celui de la catégorie initialement vide. La génération n’avait pas changé. L’import explicite de la sauvegarde a rétabli la fiche, filiation comprise, et elle a survécu à une seconde réouverture. Si le même état peut signifier « jamais créée » ou « définitivement supprimée », aucun comparateur de dates ou de valeurs ne peut distinguer ces deux histoires. [Test de caractérisation](../src-tauri/src/store/offline/tests/persistence.rs)

| Périmètre | État à la fin de l’audit |
| --- | --- |
| Application existante | Analyse du magasin, de l’extension, du formulaire, des enveloppes et des sauvegardes. Le parcours de choix manuel est toujours actif. |
| Travaux réalisés | Modèle automatique sous `cfg(test)`, simulations Rust et essais de persistance sur profils temporaires. Aucun code livré à l’exécution n’a changé. |
| Travaux soumis à accord | Schéma v6, migration, reprise durable des opérations, adaptation des écritures et retrait du choix manuel. |
| Hors mission | Synchronisation réelle, gestion cryptographique des appareils et phase 3.2. Aucun accès à Supabase, envoi de coffre, changement distant, modification de Resend ou Cloudflare, commit ou push. |

## 1. Architecture constatée

Le [rapport de finalisation](phase-3-1-finalisation-fusion-persistante.md) décrit correctement la limite de session. Sa recommandation de conserver deux variantes jusqu’au choix de l’utilisateur devient caduque. Les problèmes de filiation, de suppression et de rejeu restent entiers.

- Le [moteur](../src-tauri/src/store/offline.rs) utilise `Version(Actor, u64)`, un vecteur `seen` par opération, un journal, des dépendances en attente et les versions maximales par propriété. `receive` vérifie le prédécesseur du même auteur, attend les dépendances, ignore un doublon identique et refuse un identifiant réutilisé avec un autre contenu tant qu’il possède le journal. `raw` signale encore les divergences métier avec `Conflict`. `resolve` émet une nouvelle opération de choix. Les dates ont des règles distinctes.
- L’[adaptateur](../src-tauri/src/store/offline/entry.rs) reconstruit deux branches en mémoire. Les acteurs 1 et 2 désignent la fiche en place et le brouillon. Les liens sont numérotés à partir des noms de cette comparaison. Inverser les rôles changerait donc le départage si l’on réutilisait ces numéros entre appareils.
- Le [service d’édition](../src-tauri/src/store/edit.rs) vérifie la référence courante, une filiation unique et la base immédiate authentifiée par la [vue de session](../src-tauri/src/vault_view.rs). Il restitue les secrets omis depuis cette base. Une origine modifiée, une étiquette de départ disparue ou une base incertaine peuvent bloquer le rapprochement. L’[extension](../src-tauri/src/autofill.rs#L628) peut modifier un mot de passe pendant une saisie et compléter un site vide.
- La [commande modifier](../src-tauri/src/lib.rs#L1215) transmet des libellés de divergence à [React](../src/App.jsx#L472). Le [formulaire de choix](../src/components/vault/EntryConflictReview.jsx) exige une réponse par propriété. Seul le résultat validé est écrit. Les secrets concurrents du brouillon disparaissent si la session se termine avant la validation.
- Le [magasin](../src-tauri/src/store.rs#L998) possède plusieurs chemins de mutation. Favoris, consultations, étiquettes, catégories, import, fusion de doublons et restaurations peuvent contourner `edit_selected`. `merge_entries` utilise même `updated_at` pour choisir un mot de passe entre doublons. Une fusion explicite de deux fiches distinctes doit rester une opération métier séparée du rapprochement de deux versions d’une même fiche.

## 2. Définir « dernière modification »

Deux appareils isolés peuvent produire exactement les mêmes traces causales dans deux chronologies physiques inverses. Rien, à leur reconnexion, ne permet de savoir avec certitude quel mot de passe a été saisi le dernier ou accepté par le site. Clave peut garantir un **résultat identique à informations égales**. L’ordre causal et son extension à un ordre total sont distingués dans [Lamport, 1978](https://lamport.azurewebsites.net/pubs/time-clocks.pdf).

| Mécanisme examiné | Décision et motif |
| --- | --- |
| Heure système, date de fiche ou ordre de réception | Exclus du choix métier. Une horloge avancée ou un ancien envoi retardé pourrait imposer une ancienne valeur. |
| Compteur brut par auteur | Utile pour identifier une opération et détecter un trou. La première écriture de B peut suivre la centième écriture de A. |
| Vecteur causal et identifiant d’événement | Conserver le principe déjà présent. Le vecteur décrit ce qui a été observé et le couple auteur-compteur identifie l’événement. Voir les [vecteurs de versions pointés](https://arxiv.org/abs/1011.5808). |
| Horloge logique hybride (HLC) | Elle rapproche l’ordre logique de l’heure physique. Sa partie physique peut avantager un poste décalé dans un arbitrage concurrent. Une comparaison de deux HLC seule ne prouve pas l’observation mutuelle. Le besoin principal de Clave ne justifie pas cette dépendance. Voir [Kulkarni et coll.](https://cse.buffalo.edu/tech-reports/2014-04.pdf). |
| Rang logique global | Compatible avec la causalité, mais des centaines de consultations pourraient avantager un mot de passe écrit sur un poste très actif. |
| Rang logique **par chemin**, puis identifiant stable de l’opération | Retenu. Seules les écritures du chemin concerné font progresser son rang. La même règle s’applique sans heure commune et sans ordre de livraison imposé. |

### Identité et causalité

Dans un même espace de données, l’identifiant unique d’opération est le couple **(identifiant stable de l’auteur, compteur local)**. Le compteur commence à 1, reste strictement croissant et avance avec l’écriture durable. Un lot atomique emploie le même identifiant pour ses chemins distincts. L’identifiant d’auteur doit être opaque, stable et unique par instance d’écriture. Les petits entiers du banc sont fictifs. L’adresse IP, le nom de machine, la clé de vue, la génération des clés et l’ordre « local/distant » ne conviennent pas.

Pour `X = (a, n)` et une opération distincte `Y`, X précède Y si `Y.seen[a] >= n`. Si aucune opération n’a vu l’autre, elles sont concurrentes, y compris si leurs rangs sont différents. Un contexte impossible, une séquence qui recule ou un compteur saturé doit bloquer le candidat avant publication. Un profil cloné ou intégralement restauré ne peut pas reprendre aveuglément son ancien compteur. Il faut une nouvelle identité d’écriture ou une preuve de continuité. Ajouter un UUID aléatoire à un compteur réutilisé ne réparerait pas un vecteur devenu ambigu.

## 3. Règle automatique simulée

Le [modèle expérimental](../src-tauri/src/store/offline/tests/automatic.rs) utilise les opérations et la réception du moteur existant. Il reconstruit le point de vue de chaque auteur pour calculer son rang. Cette reconstruction coûteuse sert de référence pour de petits jeux d’essai. En production, chaque auteur devrait incrémenter directement le maximum conservé dans son état local.

1. Identifier la fiche, son incarnation et la base réellement observée. Calculer le delta entre le brouillon et **sa base**. Une propriété omise reste intacte. Une absence dans une livraison partielle ne supprime rien. Une suppression explicite porte sa propre version. Une ancienne copie complète ne crée aucune opération à partir de la comparaison avec le coffre actuel.
2. À l’écriture, fixer `rang = 1 + maximum observé sur ce chemin`, suppressions comprises. Enregistrer ce rang immuable avec l’identifiant et le contexte d’origine. Conserver le maximum même lorsqu’une valeur devient invisible. Ne jamais recalculer le rang en fonction de l’arrivée.
3. À la fusion, réunir les vecteurs par maximum composante par composante. Appliquer d’abord les suppressions décrites en section 5. Pour les valeurs admissibles d’un même chemin, choisir le maximum lexicographique `(rang, auteur, compteur)`. Comparer les identifiants dans un ordre binaire canonique et les entiers comme des entiers non signés. Un successeur causal a toujours un rang supérieur à celui de la valeur observée. À rang égal entre auteurs, le plus grand identifiant gagne.
4. Conserver la progression de **tous** les auteurs, y compris celui de la valeur écartée. Une fusion seule ne fabrique aucune nouvelle saisie. Deux valeurs identiques peuvent donner lieu à une progression causale sans nouvel historique métier.
5. Les dépendances manquantes restent en attente jusqu’à réception d’un préfixe complet. Deux copies identiques d’une opération ont un seul effet. Un identifiant réutilisé avec un autre contenu constitue une anomalie d’intégrité à isoler, sans donner la priorité au dernier paquet.

**Pourquoi le perdant ne revient pas.** Supposons que C batte B à rang égal. A observe C, ignore B et modifie le même champ. Avec le seul ordre des identifiants `C > B > A` appliqué aux versions restantes, B reviendrait après le remplacement de C par A. Ici A dépasse le rang de C, donc celui de B. Ce cas fait l’objet d’un [test dédié](../src-tauri/src/store/offline/tests/automatic/scenarios.rs).

| Cas demandé | Résultat dans le modèle |
| --- | --- |
| A · Mot de passe et e-mail | Les deux chemins avancent indépendamment. |
| B · Copie ancienne complète | L’ancienne version conserve son rang. Le poste en retard récupère le résultat courant. |
| C · Deux mots de passe hors ligne | Deux événements concurrents, un seul gagnant. Le décalage d’horloge ne change rien au choix. |
| D · Mot de passe commun, notes et e-mail distincts | Seul le mot de passe est départagé. Les notes et l’e-mail subsistent. |

Un rang supérieur peut favoriser la branche ayant réécrit plusieurs fois le même champ. À rang égal, l’identifiant crée un biais stable. C’est le prix du départage reproductible. Une opération concurrente **encore inconnue** peut légitimement changer le résultat lors de sa première réception. Un simple rejeu ne le peut pas. Une ressaisie volontaire d’un ancien texte reste une nouvelle opération.

## 4. Fusion des propriétés

Le [modèle réel](../src-tauri/src/store.rs#L78) et sa [projection exhaustive](../src-tauri/src/store/offline.rs#L106) fixent le périmètre. Les colonnes ci-dessous distinguent la simulation du travail d’intégration.

| Donnée | Règle proposée et niveau de preuve |
| --- | --- |
| `lineage` | Identité stable à préserver. Toute ambiguïté interdit un rapprochement destructeur. Deux fiches jumelles peuvent légitimement avoir les mêmes valeurs. |
| `plateforme`, `email`, `mdp`, `notes`, `totp_secret`, `favorite` | Un registre indépendant par propriété, simulé. `email` est aujourd’hui le seul champ identifiant ou adresse e-mail. Pour le TOTP, la graine complète est atomique. Les codes temporaires calculés restent hors de l’état répliqué. |
| `site` et `icon_url` | L’icône liée porte la version du site correspondant. Une modification de l’icône ne réécrit jamais l’URL. Un changement d’origine invalide l’ancienne icône. Une icône sans URL est attachée à la période sans site. Ces cas ont été simulés. |
| `created_at`, `updated_at`, `last_accessed` | Conserver la création d’origine, les autres dates comme métadonnées indépendantes. Les consultations ne modifient aucun rang de secret. Le test inverse les dates d’affichage sans modifier les gagnants. |
| Catégorie, libellé et couleur des étiquettes, appartenances `tags` | Identités de catalogue stables et liens par identifiant. Renommer, recolorer, déplacer et retirer un lien sont des actions distinctes. Les simulations utilisent des identifiants fictifs. Le catalogue réel est encore indexé par nom. |
| Champs personnalisés, informations personnelles structurées | `PasswordEntry` ne contient aujourd’hui ni collection personnalisée ni bloc d’identité personnelle distinct. Le banc simule présence, clé, contenu et confidentialité par identifiant de champ. Pour de futurs objets structurés, versionner chaque feuille sous l’incarnation de son parent. |

**Règles d’intégration à valider.** Conserver les protections d’origine du remplissage. Si le site change pendant qu’un autre auteur modifie un secret, préserver les deux champs gagnants et leur provenance, puis suspendre le remplissage et l’envoi automatique vers la nouvelle origine tant que la liaison n’est pas établie par une action fiable sur cette origine. Une discordance d’origine ne doit jamais transférer silencieusement le secret. L’utilisateur n’a pas à comparer deux variantes.

- Une suppression d’étiquette invalide ses liens, même si son nom est réutilisé. Un renommage ne crée aucun lien. Deux noms identiques restent deux identités, avec un suffixe d’affichage déterministe si nécessaire. Pour des liens non ordonnés, l’ordre est une projection stable. Une collection réellement ordonnée nécessite une position versionnée séparément.
- Le plafond actuel de 12 étiquettes est appliqué par `normalize_tags`. L’union de deux listes valides peut le dépasser. Garder tous les liens dans le document et faire évoluer la projection avant activation. La limite peut encadrer les nouveaux ajouts. Aucun raccourcissement silencieux à la sauvegarde suivante.
- Une suppression de catégorie doit inclure, dans le même lot, les suppressions des fiches qu’elle contenait à la base observée. Une création concurrente inconnue de ce lot conserve son identité et rejoint un espace de repli stable, sans recréer la catégorie. Les suppressions de lots, redirections de doublons et collisions de noms restent à tester de bout en bout.
- Un brouillon ancien et une écriture de l’extension sur la **même installation** ne constituent pas deux appareils. Conserver la base vérifiée et les champs touchés. Pour ces deux propositions locales divergentes, je recommande de garder sur chaque champ disputé la valeur déjà enregistrée, d’intégrer les autres changements du brouillon et de publier une seule mutation locale pour le delta retenu. Une édition commencée après relecture de cette valeur peut la remplacer. Ne pas attribuer artificiellement au brouillon la connaissance des écritures intervenues pendant sa saisie. Ce cas précis reste à intégrer et à tester.

## 5. Suppressions et restaurations

Une suppression gagne sur une édition concurrente, y compris si cette édition a un rang élevé. Pour chaque chemin supprimable, conserver un **marqueur de suppression** compact, soit le plus grand numéro de suppression connu par auteur. Une suppression n’a besoin d’aucun mot de passe, libellé privé ou contenu de note. La corbeille conserve séparément les données que l’utilisateur peut encore restaurer.

- À la fusion, réunir les marqueurs par maximum pour chaque auteur. Une valeur ne reste admissible que si son contexte couvre **toutes** les suppressions du chemin. Deux suppressions indépendantes subsistent. L’absence de l’objet dans une livraison ne vaut jamais suppression.
- Une édition de feuille ne réécrit pas la présence du parent. Une restauration explicite doit observer les suppressions et créer une nouvelle incarnation du parent avec le contenu voulu. Les anciennes feuilles, même absentes du contenu restauré, restent attachées à l’ancienne incarnation. Une restauration qui ignore une suppression concurrente ne peut pas la neutraliser.
- Le même principe s’applique à une propriété effacée ou à un lien retiré. Une nouvelle saisie après observation de l’effacement est recevable. Pour une restauration d’historique sur une fiche active, créer une nouvelle écriture des seuls champs changés. Une copie volontaire distincte reçoit sa propre filiation.
- Ni la purge manuelle ni les 30 jours de [rétention de la corbeille](../src-tauri/src/store.rs#L948) ne doivent effacer la preuve causale. En l’absence de preuve que les anciennes copies sont définitivement écartées, conserver les marqueurs. Si les limites sont atteintes, refuser la publication et préserver le dernier état valide.

**Pourquoi un seul gagnant suffit dans le modèle.** Les suppressions d’un chemin s’accumulent. Deux valeurs encore admissibles au moment de leur comparaison ont toutes deux vu les suppressions réunies. Une nouvelle suppression réellement inconnue à ce moment invalidera ces deux valeurs. Si l’une l’avait vue, son état complet aurait déjà apporté le marqueur. On peut donc éliminer la valeur perdante, garder le maximum de rang et le contexte, puis fusionner les résumés sans la réintroduire. Ce raisonnement suppose des contextes complets, des identifiants uniques et des états valides. Une opération isolée dépourvue de ses dépendances ne satisfait pas ces hypothèses.

## 6. Informations durables minimales

| Ensemble à conserver sous chiffrement | Finalité |
| --- | --- |
| Données métier et état local existant | Conserver fiches, catégories vides, étiquettes et couleurs, historique, corbeille et groupes. Une seule représentation faisant autorité pour chaque valeur courante. |
| Identité logique du coffre, base initiale, identifiants stables, incarnations, liens | Distinguer une filiation d’un homonyme et une restauration d’une ancienne copie. Séparer cette identité de la génération qui change à la rotation des clés. |
| Auteur local, prochain numéro réservé ou dernier utilisé, vecteur des préfixes appliqués, révision locale | Prévenir la réutilisation et contrôler la base d’une publication. Ne pas importer l’autorité d’écriture d’un autre profil. |
| Par chemin, rang maximum, version gagnante et son rang, contexte observé, marqueurs | Détecter causalité et concurrence, absorber les rejeux, empêcher le retour d’une valeur écartée. Les contextes identiques peuvent être mutualisés. |
| Opérations locales en attente, dépendances reçues incomplètes, lots et progression | Reprendre après fermeture sans double application. Un instantané complet peut remplacer une file de deltas seulement si le même contenu et ses versions restent reconstructibles. |
| Identifiants et preuves de contenu des opérations non compactées, point de reprise validé | Distinguer un doublon d’une collision. Après compactage, ignorer toute ancienne opération sous le préfixe validé sans la réexécuter. Détecter aussi une divergence historique exige une preuve conservée ou un point de contrôle vérifiable. |

Ne pas conserver toutes les branches secrètes uniquement pour arbitrer. Borner les files et la rétention des valeurs intermédiaires, effacer les tampons sensibles et ne rien exposer par les diagnostics, l’IPC ou les exports ordinaires. Distinguer les modifications **enregistrées**, même en attente de rapprochement, des brouillons jamais soumis. Sauvegarder automatiquement les brouillons secrets introduirait une nouvelle politique de conservation.

## 7. Stockage local et compatibilité

En [v4](../src-tauri/src/store.rs#L956), le document est un bloc scellé avec format, version et algorithme authentifiés. L’authentification locale est dans un fichier distinct. En [v5](../src-tauri/src/store/rotation.rs#L14), le fichier contient un en-tête authentifié, la génération, les enveloppes d’accès, la biométrie éventuelle et un numéro de kit facultatif. Les deux déchiffrent le même [`VaultState`](../src-tauri/src/store.rs#L158). La génération et son témoin local concernent les rotations. Ils ne comptent pas les mutations de fiches.

Le sérialiseur actuel de `VaultState` accepte puis oublie une propriété inconnue, ce qu’une sonde en mémoire reproduit. Les lecteurs externes actuels rejettent en revanche une version inconnue dans une enveloppe v4 ou un en-tête v5. Un champ optionnel ajouté au document existant pourrait donc disparaître lors d’un enregistrement par un ancien client. L’historique est restaurable, réindexé et purgeable. Les notes, fausses fiches et caches n’offrent pas de transaction causale.

| Risque | Un document chiffré versionné, solution recommandée | Compagnon chiffré |
| --- | --- | --- |
| Écriture partielle ou arrêt brutal | Un candidat, une vérification de l’ensemble et un point de publication. | Deux renommages successifs laissent une fenêtre de désaccord dans les deux ordres. |
| Cohérence | Les valeurs, compteurs, opérations et suppressions sont scellés ensemble. | Il faut lier chaque paire à son coffre et à sa révision, puis conserver les deux générations jusqu’à validation. |
| v4 et v5 | Deux lecteurs historiques, une conversion contrôlée vers un document courant. | Il faut initialiser le compagnon, distinguer sa perte d’une première installation et protéger chaque ancienne voie d’écriture. |
| Clients anciens | Version extérieure incompatible et destination protégée des anciens chemins d’écriture. | Un client ancien continue à écrire le fichier principal sans mettre le compagnon à jour. |
| Récupération et rotation | Conserver les modes d’ouverture existants et republier l’état complet sous la protection prévue. | Chaque changement de protection doit retrouver et reprotéger aussi le compagnon. |
| Sauvegarde et reprise | Un état cohérent à relire. Les exports métier restent un flux distinct. | Une copie d’un seul fichier peut perdre les preuves de suppression. Il faut refuser les paires incomplètes. |
| Coût | Hausse de taille et de mémoire à chaque scellement. | Un protocole correct exigerait, par exemple, des paires immuables et un manifeste authentifié publié atomiquement, avec récupération des générations incomplètes. |

Le compagnon peut fonctionner avec une vraie transaction et l’exclusion de tous les anciens écrivains. Il imposerait alors lui aussi un nouveau protocole persistant. Le gain de compatibilité serait limité. Le document unique réutilise le mécanisme de publication dont Clave dispose déjà.

## 8. Migration locale proposée, non implémentée

1. **Exclure les autres écrivains.** Exiger l’exclusivité du profil pendant le basculement, y compris face à une ancienne application déjà ouverte. Le verrou Rust et le [module d’instance unique](../src-tauri/src/lib.rs#L2624) ne démontrent pas à eux seuls cette exclusion sur toutes les plateformes. En cas de doute, conserver la source et différer la migration.
2. **Authentifier la source et inventorier les données avant toute normalisation destructive.** En v4, contrôler ensemble le document scellé et son enveloppe d’authentification, y compris une configuration interrompue. En v5, vérifier l’en-tête et le contenu du même fichier. Lire l’état brut authentifié avant le filtrage des éléments expirés par [`normalize_state`](../src-tauri/src/store.rs#L876). Extraire les preuves de suppression encore fiables sans prolonger la rétention des secrets expirés. Préserver les historiques détachés et les groupes. Une suppression historique suivie d’une restauration ne doit pas masquer une fiche active.
3. **Initialiser une base de référence.** Conserver les filiations valides, attribuer une identité aux objets qui en manquent et reconstruire les liens vérifiables. Donner aux champs initiaux un état commun de départ, sans inventer des opérations passées d’après les dates. Bloquer les identités ambiguës qui rendraient la conversion destructive. Les anciennes suppressions déjà purgées sont irrécupérables. Deux copies v4/v5 réécrites indépendamment ne prouvent pas une histoire commune. Ne jamais admettre automatiquement une telle copie comme branche récente.
4. **Préparer un unique document v6.** Reprendre la clé de contenu et les enveloppes d’accès existantes sans rotation imposée. Pour v4, intégrer l’enveloppe vérifiée en conservant la compatibilité des anciens accès biométriques et de récupération. Pour v5, préserver génération, identifiant de kit facultatif, enveloppes et contexte biométrique historique, notamment le libellé `v5` de [`biometric_aad`](../src-tauri/src/store/rotation.rs#L61). Authentifier la version extérieure et l’en-tête du nouveau document. Utiliser le scellement existant avec un nonce frais. Ne créer aucun identifiant de kit fictif.
5. **Vérifier avant publication.** Contrôler les bornes, l’espace libre et la taille finale encodée. Écrire un temporaire voisin privé, synchroniser, relire les octets, authentifier, déchiffrer et comparer le contenu complet attendu, y compris versions, références, liens, suppressions et attentes. Recontrôler l’ouverture, la source et la révision sous verrou. Au moindre échec, ne rien publier.
6. **Écarter les anciennes écritures.** Je recommande un chemin canonique réservé à v6 pour que même un ancien processus qui aurait déjà préparé une écriture ne puisse remplacer ce document. Publier le candidat sans écraser une v6 préexistante. Une fois la publication durable et la réouverture vérifiée, neutraliser les anciens points d’entrée par des marqueurs de format incompatible. Prévoir la reprise de ce nettoyage après interruption et éviter de laisser une seconde copie active. Ne jamais entretenir deux coffres en parallèle.
7. **Reprendre sans régression.** Avant publication, la source reste la référence. Dès que la destination existe, sa lecture est prioritaire et obligatoire. Un document présent mais invalide, une destination absente après retrait de l’ancien format ou une durabilité incertaine impose un diagnostic et la conservation des éléments récupérables. Aucun repli automatique sur un ancien coffre, aucune initialisation vide. Après validation, toutes les mutations, restaurations et rotations doivent publier ensemble données et état causal. Une interruption après publication et avant réponse doit permettre de reconnaître une mutation déjà appliquée.

Le [chemin ordinaire](../src-tauri/src/store.rs#L2115) écrit un temporaire voisin, le synchronise et le remplace. La [publication vérifiée](../src-tauri/src/store/rotation.rs#L441) relit et authentifie en plus le candidat utilisé pour rotation ou restauration. Généraliser ces contrôles au futur document et prendre en compte le résultat de synchronisation du répertoire. Les bornes actuelles sont de 256 Mio pour le coffre, 16 Kio pour l’authentification et 32 Mio pour un import. Mesurer aussi la mémoire maximale lors de la comparaison des états et le coût de la réécriture complète.

### Invariants à conserver

Aucune modification de l’AES-256-GCM, d’[Argon2id v19](../src-tauri/src/store.rs#L1762) (65 536 Kio, 3 passes, parallélisme 4, sortie de 32 octets), du maître local, des mécanismes historiques, de la biométrie ou du fonctionnement hors ligne. Le [code unique de 160 bits](../src-tauri/src/store.rs#L1900) reste entier, avec huit groupes Base32. Le [PDF initial](../src/lib/emergencyKit.js#L32) le présente en deux parties de quatre groupes chacune. Le [générateur Rust du kit de remplacement](../src-tauri/src/store/rotation/kit.rs) utilise actuellement une ligne de code complète. Les deux parcours restent intacts. L’OTP et le TOTP du compte Cloud sont indépendants des graines TOTP des fiches et ne sont pas modifiés.

## 9. Sauvegardes, rejeux et limites

Les [sauvegardes](../src-tauri/src/store.rs#L1515) portent leur propre numéro. L’export courant choisit la version 4, 5 ou 6 selon les étiquettes et couleurs. Il transporte les accès actifs et le catalogue correspondant. L’historique, la corbeille et les preuves causales n’y figurent pas. [`merge_backup`](../src-tauri/src/store.rs#L1655) peut également ajouter une ancienne variante sous une nouvelle filiation lorsque le contenu a changé. La vérification de génération protège le contexte de l’import, sans garantir la fraîcheur des fiches.

- **Rapprochement automatique.** Accepter uniquement des états versionnés d’une base commune établie. Une copie non versionnée ne fait jamais avancer l’état causal. Une opération entrante appliquée ne devient pas une nouvelle écriture locale.
- **Restauration demandée.** Préserver la lecture des anciennes sauvegardes. Une récupération volontaire de données historiques est une action nouvelle. L’import d’archives sans contexte doit rester distinct du coffre actif ou être traité comme création volontaire de copies, sans remplacement implicite, sans contournement des marqueurs et sans réutilisation des compteurs. Aucune question de départage par champ. La politique de récupération sur profil vierge devra être testée séparément.
- **Retour intégral à une ancienne image du disque.** Si le coffre et toutes ses preuves locales reviennent au même instant passé, la machine seule ne peut détecter les événements ultérieurs. Un état plus récent conservé indépendamment serait nécessaire pour établir la fraîcheur. Un poste restauré peut travailler hors ligne dans un contexte distinct. Ne pas le traiter comme un écrivain dont la continuité est prouvée.
- **Portée du modèle.** Les simulations supposent des auteurs distincts, des opérations valides, une base commune et la livraison finale des mêmes changements. Elles n’authentifient aucun appareil. Les contextes transitivement incohérents, les limites de file, les écritures concurrentes entre processus, les compteurs épuisés, les migrations de très grands coffres et la purge sûre des preuves nécessitent encore des tests.

## 10. Vérifications exécutées

Sur Windows, avec des données fictives et des répertoires temporaires. La compilation Rust hors ligne a utilisé une copie isolée des sources, manifestes et ressources nécessaires, avec comparaison des empreintes des fichiers Rust du dépôt et de la copie. Clé de publication Cloud désactivée pour ce banc et transports d’authentification simulés. Les tests précédents restent en place, dont ceux qui décrivent le choix manuel encore livré.

| Contrôle | Résultat de cette révision |
| --- | --- |
| `pnpm check --offline --locked -- --test-threads=6` | **278 réussis, 0 échec, 5 ignorés**, soit 17 nouveaux tests réussis. |
| `pnpm check --offline --locked --lib -- store::offline store::rotation::tests::publication --test-threads=6` | **35/35**, dont les 18 tests historiques, 13 simulations automatiques, 2 tests de caractérisation et 2 de compatibilité et publication. |
| `pnpm test:unit` | **116/116**. |
| `python -B tests/test_tauri_static_app.py` | **9/9**. |
| `rustfmt --check` sur les nouveaux modules et `git diff --check` | Réussite. |

Les cinq tests ignorés concernent le trousseau natif, la reprise OTP sous Windows, le presse-papiers Windows, Windows Hello et WebView2. Cargo signale des chemins encore inutilisés dans la bibliothèque et un repli sur la copie des fichiers du cache incrémental. L’interface et le code d’exécution sont inchangés. Le build web et Playwright n’ont pas été relancés. Les chiffres Playwright du précédent rapport restent historiques.

### Couverture des quinze situations

| Cas | Observation et niveau de preuve |
| --- | --- |
| 1, 2, 8 · Propagation, ancienne copie, modifications successives | [Simulations](../src-tauri/src/store/offline/tests/automatic/scenarios.rs) sur états complets versionnés. Trois modifications, doublons, réinjection des anciens états et rattrapage du poste en retard. |
| 3, 4, 5 · Champs différents ou identiques, horloges décalées | Projection des propriétés réelles et changements simultanés. Dates synthétiques inversées entre 1 et le maximum 64 bits, puis égales. Aucun changement de l’horloge système. |
| 6, 7, 15 · Désordre, répétitions, convergence | Les **120 permutations** de cinq opérations sont testées, chaque opération livrée deux fois, avec reconstruction intermédiaire du journal en mémoire. Comparaison des états complets dans plusieurs ordres et regroupements. Réutilisation incohérente d’un identifiant refusée par le journal. |
| 9, 10 · Suppression et restauration | Deux suppressions indépendantes, ancienne copie, édition concurrente, restauration explicite, quatre modifications tardives de l’ancienne incarnation et restauration qui ignore une deuxième suppression. Retraits de propriétés, de liens et de parents imbriqués. |
| 11 · Fermeture avec opérations en attente | **Simulation en mémoire uniquement.** Destruction de la réplique puis reconstruction à partir du journal de test, avec comparaison des attentes. Le stockage de ce journal à travers un arrêt réel reste à démontrer. |
| 12, 13 · Arrêt brutal et redémarrage | [Sous-processus réels](../src-tauri/src/store/rotation/tests/publication.rs) interrompus après vérification juste avant remplacement puis juste après retour du remplacement, en v4 et v5. Quatre sorties contrôlées. Une nouvelle instance retrouve exactement l’ancien puis le nouvel état, historique compris. Le candidat est construit par le test sur le chemin vérifié. Aucune simulation de coupure électrique ou de panne du futur format. |
| 14 · Sauvegarde | [Import réel sur coffre fictif](../src-tauri/src/store/offline/tests/persistence.rs) après purge et réouverture en v4 et v5. Le test confirme la possibilité de retour par import explicite. Le comportement cible du futur import reste à valider. |

Les sondes de compatibilité vérifient la perte d’une propriété inconnue au passage par `VaultState` et le rejet d’une version extérieure inconnue en mémoire. Elles ne constituent ni une migration ni un essai d’écriture d’un ancien exécutable sur une v6.

## 11. Décision requise et prochaine étape

**Autorisez-vous le temps B de la phase 3.1 avec un document local chiffré v6 unique, la migration contrôlée depuis v4 et v5 et le remplacement de l’arbitrage manuel par la règle automatique décrite ici ?**

Après accord, commencer par les tests de migration et de non-régression sur copies synthétiques. Couvrir les deux modes d’ouverture, le maître, le kit complet et ses deux parties, les anciens emplacements de récupération, la biométrie, les sauvegardes, la rotation et les tentatives d’écriture d’anciens clients. Injecter une panne à chaque étape, y compris disque plein, temporaire tronqué, échec de synchronisation et interruption du retrait des anciens fichiers. Exiger une réouverture avec opérations en attente, une fusion, un deuxième redémarrage puis un rejeu sans retour d’une valeur ni d’une fiche supprimée. Vérifier enfin tous les chemins de mutation et l’absence de choix manuel dans l’interface.

**La phase 3.1 reste ouverte.** Aucun format persistant n’a été modifié. La phase 3.2 reste hors de cette autorisation.
