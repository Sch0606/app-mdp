# Clave Cloud — Phase 3.1 · Identifiants et conflits hors ligne

## Périmètre

Ce lot répond à l’[audit de préparation](audit-preparation-phase-3-synchronisation.md#72-identités-et-compatibilité-avec-les-mutations-existantes). Il comporte deux parties dont les garanties sont différentes.

- **Dans Clave**, les identifiants locaux, les restaurations et les contrôles de cible ont été renforcés. La liste peut suivre une fiche au rechargement. Une référence périmée ne permet plus de supprimer la fiche voisine.
- **Dans les tests Rust uniquement**, deux ou trois répliques fictives échangent des opérations en mémoire. La fusion, les marqueurs de suppression et les décisions de résolution sont exécutables. Aucun de ces échanges ne tourne sur les coffres des utilisateurs. Un arrêt du processus détruit le journal de simulation.

Aucune communication avec Supabase, aucune migration locale ajoutée, aucune activation de la synchronisation, aucun enregistrement d’appareil ou échange de clés. Les identifiants d’acteurs des essais sont de simples entiers.

## 1. Inventaire vérifié avant les changements

Sources principales dans [le magasin Rust](../src-tauri/src/store.rs), [les commandes](../src-tauri/src/lib.rs), [le formulaire](../src/components/vault/EntryDrawer.jsx), [la vue IPC](../src-tauri/src/vault_view.rs), [les importateurs](../src-tauri/src/importers.rs) et [le remplissage](../src-tauri/src/autofill.rs).

**Un seul modèle persistant d’entrée, `PasswordEntry`.** Un accès peut représenter un site ou une application. Un import peut produire une fiche incomplète. Aucun type distinct pour carte bancaire, identité civile, adresse postale, note autonome, contact ou collection de champs personnalisés. Les informations de ce genre saisies dans les notes restent du texte libre. Les découper automatiquement serait ambigu.

| Propriété réelle | Modifications et origine | Unité du simulateur |
| --- | --- | --- |
| `lineage` | Filiation interne. Attribuée à la création ou lors de la reprise d’une ancienne fiche. Exclue du formulaire. | Identité de l’objet |
| `plateforme` | Nom, titre, application, libellé d’import ou domaine proposé par l’extension | `Title` |
| `email` | Un unique champ « Identifiant ou e-mail ». Deux changements de ces deux usages concernent la même propriété. | `Login` |
| `mdp` | Saisie, génération, extension, import, restauration et fusion locale de doublons | `Password` |
| `site` | Une adresse. L’extension peut compléter une adresse absente. | `Site` |
| `icon_url` | Icône mémorisée, remplacée ou effacée à la suite d’un changement de site ou d’une erreur | `Icon`, contrôlée avec `Site` |
| `notes` | Texte privé multiligne, y compris les informations libres importées | `Notes` |
| `totp_secret` | Graine ou URI importée. La génération locale extrait le secret et utilise six chiffres et 30 secondes. Aucun champ indépendant pour l’émetteur, l’algorithme, le libellé ou la période. | `Totp`, valeur indivisible |
| `favorite` | Favori, import, restauration, fusion de doublons | `Favorite` |
| `tags[]` | Liens vers des étiquettes normalisées, ajout, retrait, renommage, regroupement. Douze liens au maximum, noms limités à 32 caractères. | Un `Tag(id)` par lien, sans dépendance à l’ordre |
| `created_at`, `updated_at`, `last_accessed` | Métadonnées en secondes. Création, modification, favori, consultation, import, restauration ou fusion peuvent affecter ces dates. | `Created`, `Updated`, `Accessed` distincts |
| Appartenance à `categories` | Clé de la carte qui contient le tableau d’accès. Les espaces se créent, se renomment, se suppriment et se restaurent, même vides. Aucun sélecteur de déplacement individuel dans le formulaire actuel. | `Category` est un lien. Le déplacement individuel est simulé. |

**Structures autour de l’accès**

- `VaultState.categories` associe des noms à des listes. `tags` contient aussi les étiquettes sans accès. `tag_colors` associe un nom à une des six couleurs explicites. Une couleur absente signifie automatique. Le changement de nom peut réaffecter les liens ou les regrouper. Le modèle donne des identifiants fictifs aux espaces et étiquettes et distingue `Name` de `Color`.
- `history[]` contient des `ActivityRecord` avec catégorie, action, copie complète `entry`, date et `entry_index` susceptible de changer ou de se détacher. `trash[]` contient catégorie, copie complète, date et groupe facultatif. `trashed_categories[]` conserve identifiant de groupe, catégorie et date. Restaurer peut modifier tous les champs d’une fiche. Une purge peut retirer des versions. Ces collections locales ne sont pas un journal de causalité. Le simulateur suit les effets sur les fiches et conserve ses propres suppressions.
- Les résumés, les indicateurs `has_*`, la force, les résultats de santé, les codes temporaires, les aperçus d’import et les sélections ne sont pas des champs éditables. Les options de [partage](../src-tauri/src/share.rs) sélectionnent une projection ponctuelle. Les préférences, l’authentification, les facteurs du compte, le maître et le kit ne font pas partie des fiches.
- CSV, Bitwarden JSON et KeePass XML convergent vers `PasswordEntry`. Bitwarden filtre les types autres que la connexion et retient la première URI non vide. Les clés KeePass reconnues sont converties, sans import général des propriétés arbitraires. Le formulaire transmet une valeur absente pour certains secrets intacts. Le pont Rust préserve alors l’ancienne valeur. La comparaison porte sur les entrées complètes après cette interprétation.

## 2. Identité locale et références d’action

**Avant ce lot**, les fiches récentes recevaient déjà 16 octets aléatoires encodés en base64. L’édition conservait la filiation. Une fiche ancienne sans identifiant en recevait un nouveau à chaque lecture avant enregistrement. Une sauvegarde Clave transportait les filiations mais la fusion les remplaçait. Deux contenus identiques pouvaient être confondus. La sélection React conservait la position, même lorsque son occupant changeait.

**Comportement livré**

1. Les nouvelles créations et les imports tiers utilisent le générateur existant avec une vérification d’unicité qui inclut les autres catégories, le lot en cours, la corbeille et les filiations historiques. Une valeur fournie par un import tiers ne devient pas l’identité de la fiche.
2. Pour une ancienne fiche v4 ou v5 sans filiation, l’attribution paresseuse existante utilise le préfixe aléatoire du document déjà authentifié et un ordinal déterministe avant toute mutation. Une empreinte SHA-256 avec domaine distinct est réduite à 16 octets et vérifiée contre les identifiants réservés. Aucun contenu de champ, mot de passe ou clé de coffre ne participe à ce calcul. Le même document relu donne les mêmes identifiants. L’écriture normale suivante conserve le champ existant. L’ordre ne sert plus après cette attribution. Les dates absentes ne fluctuent plus à chaque lecture dans une même instance.
3. Une sauvegarde Clave vérifiée conserve une filiation valide et libre lors de la création d’une fiche. Le rapprochement est limité à une correspondance par fiche et privilégie la même identité avec le même contenu. La règle historique de rapprochement par contenu dans la catégorie demeure pour les autres correspondances disponibles. Elle conserve alors l’identité locale. Les favoris et les icônes doivent correspondre. L’union des liens doit tenir dans la limite de douze étiquettes. En cas d’incompatibilité, les variantes sont conservées séparément. Si l’identité est occupée, la copie reçoit un identifiant distinct. La restauration depuis l’historique ou la corbeille vérifie aussi les autres catégories et les suppressions. Les cas historiques ambigus restent soumis aux protections de purge existantes.
4. La vue reçoit un pseudonyme `identity` calculé avec la clé de session et la filiation. Il reste stable dans la session et change après verrouillage. La filiation brute reste dans Rust. Le [réducteur](../src/state/vaultReducer.js) recherche une correspondance unique encore visible, sinon désélectionne. Les consultations tardives sont vérifiées. La [liste](../src/components/vault/EntryList.jsx) emploie la même identité pour ses lignes et le retour de copie.
5. La référence d’action distincte lie la session, la position, la catégorie, la filiation, la date de modification et toutes les données éditables, dont les étiquettes, le favori et l’icône. La consultation seule n’invalide pas un brouillon. [Les actions React](../src/App.jsx) transmettent la référence. Rust contrôle les cibles sous le verrou du magasin avant suppression, favori, consultation et fusion des deux doublons, comme pour l’édition. Le refus d’enregistrement laisse le brouillon ouvert.

## 3. Comparaison et causalité dans le simulateur

Le [module Rust](../src-tauri/src/store/offline.rs) est inclus sous `#[cfg(test)]`. Sa projection déstructure exhaustivement le véritable type `PasswordEntry`. L’ajout d’un champ oblige à réexaminer la projection à la compilation des tests. La comparaison de deux états complets d’une même fiche produit uniquement les chemins changés. Une chaîne vide pour un secret facultatif, une note, une adresse ou une icône représente son absence. Une suppression est une écriture explicite d’absence. L’omission d’un champ dans une opération ne fait rien.

Une opération contient son objet, le couple auteur et compteur, les derniers compteurs contigus connus par auteur, les chemins modifiés et leurs nouvelles valeurs. Les contrôles de présence et de cohérence sont distingués des chemins réellement modifiés. Le journal permet de retrouver les versions précédentes à la frontière connue lors de l’écriture. Il évite de recopier la fiche complète pour un changement de titre.

- **Succession**. Une nouvelle écriture sur un chemin remplace dans la vue courante les versions de ce chemin qu’elle a observées. Les opérations d’origine restent accessibles.
- **Concurrence**. Si aucune des deux écritures n’a connaissance de l’autre, les deux versions restent candidates. Deux valeurs égales sont lisibles directement. Des valeurs différentes exigent un choix. Les autres chemins convergent séparément.
- **Désordre et rejeu**. Une opération attend tous ses prédécesseurs. Un doublon exact est sans effet. Une réutilisation du même couple avec un autre contenu est rejetée. La reconstruction rejoue aussi les opérations en attente.
- **Dates**. Pour les dates concurrentes uniquement, la projection affiche le minimum des dates de création et le maximum des dates de consultation ou de modification. Les valeurs d’origine restent récupérables. Aucune date ne décide du secret à conserver.

Le vecteur évite les erreurs de comparaison d’horloges et les conflits artificiels entre champs. Il croît avec les auteurs connus. Le simulateur conserve tout le journal, parcourt les opérations pour retrouver les antécédents et ne borne pas la file d’attente. Il suppose des acteurs distincts et des opérations issues du modèle local. Il ne valide aucun paquet réseau.

## 4. Conflits et cohérence

Une résolution désigne le chemin, l’ensemble exact des versions examinées et la version retenue. Elle produit une nouvelle opération causale. Si une troisième version arrive avant confirmation, la décision périmée échoue. Si deux décisions incompatibles sont prises hors ligne, elles forment un nouveau conflit. Aucun écran de résolution n’a été ajouté.

| Cas | Traitement exécuté en mémoire |
| --- | --- |
| Mot de passe contre identifiant | Les deux changements sont lus ensemble. |
| Titre et identifiant contre notes et site | Les quatre valeurs sont disponibles. |
| Deux mots de passe, avec notes et identifiant modifiés séparément | Le mot de passe reste en conflit. Notes et identifiant restent lisibles. |
| Suppression de propriété contre édition | Les deux possibilités, absence comprise, restent sélectionnables. |
| Suppression de fiche contre plusieurs éditions | La présence de la fiche est en conflit. Les feuilles restent récupérables. Le choix de conservation rétablit les éditions. Une simple absence de livraison ne supprime rien. |
| Deux suppressions indépendantes | Deux marqueurs distincts, sans effet sur une troisième fiche. |
| Site et icône | Les différences sont suivies séparément. La résolution garde une paire cohérente. Un changement de site avec une ancienne icône doit expliciter son remplacement ou son retrait. |
| Champs personnalisés fictifs | Chaque élément possède une identité, une clé, une valeur et un indicateur de confidentialité. Chaque feuille peut évoluer séparément. La suppression du parent est détectée face à une modification interne. |
| Même clé sous deux identifiants | Le contrôle de collection signale la collision après suppression des espaces périphériques et passage en minuscules. Les deux éléments restent disponibles pour renommage ou retrait. |
| Même identifiant pour deux créations | Les versions de création diffèrent. La résolution reconstruit la branche choisie pour éviter de combiner une clé avec la valeur d’une autre création. |
| Étiquettes | Chaque lien se fusionne séparément. Un dépassement de douze liens est signalé, sans troncature dans le simulateur. Un renommage et une couleur peuvent évoluer indépendamment. |

## 5. Confidentialité et compatibilité

Le module n’a ni sortie réseau, ni stockage, ni sérialisation des opérations. Les chaînes de valeurs sont détenues dans des tampons `Zeroizing`. Les valeurs, objets et opérations n’implémentent pas `Debug`. Les chemins sont des variantes fixes et des identifiants techniques. Les nouvelles assertions sur des contenus produisent un booléen. Les essais utilisent des sentinelles et contrôlent les diagnostics ainsi que l’absence de fonctions usuelles de journalisation dans le moteur. Ces vérifications ne constituent pas une preuve d’effacement de toute copie mémoire.

Aucun changement des structures sérialisées, enveloppes, paramètres AES-256-GCM et Argon2id, mot de passe maître local, code unique de récupération de 160 bits ou PDF en deux parties. La récupération OTP/TOTP du compte reste distincte. Le magasin continue à chiffrer le document complet lors d’une écriture. La granularité par champ concerne les opérations simulées. Les historiques existants, la rétention de la corbeille et la fusion manuelle des doublons conservent leurs fonctions propres.

## 6. Simulations et validation

Les [scénarios de fusion](../src-tauri/src/store/offline/tests.rs) partent d’une base commune. Chaque réplique possède ses propres opérations et compteurs. Les livraisons dans des ordres différents incluent des doublons. Après échange complet, les tests comparent les versions courantes, les vecteurs et les journaux, puis vérifient les champs attendus. Les assertions portent aussi sur les valeurs conservées derrière un conflit et sur le refus d’une décision devenue périmée.

| Scénarios demandés | Preuve |
| --- | --- |
| 1 à 4 · Entrées distinctes, champs distincts, conflits simples et multiples | Cas du mot de passe et de l’identifiant, quatre éditions simultanées, dates divergentes, troisième branche, mêmes valeurs et résolutions concurrentes |
| 5 à 7 · Retrait, ajout et objet imbriqué | Suppression et recréation de notes, ajout de deux éléments, collisions de clés et d’identités, édition de feuilles différentes, retrait du parent, couple site et icône |
| 8 et 9 · Suppressions d’entrées | Conflit de présence avec récupération de toutes les modifications, deux suppressions indépendantes et témoin intact |
| 10 et 11 · Rejeu et désordre | Réception en ordre inverse, trou de séquence avant et après reconstruction, rejeu identique et rejet d’un contenu divergent sous le même numéro |
| 12 · Fermeture, réouverture et rechargement | Deux répertoires temporaires, deux maîtres locaux, sauvegarde commune et passage d’un magasin en v5. Éditions hors ligne indépendantes, destruction des deux instances, réouverture v4 et v5, comparaison des fiches relues et fusion des différences en mémoire. Contrôle séparé de la lecture sans réécriture sur une ancienne fiche. |
| 13 · Conservation des conflits | Reconstruction d’une réplique à partir du journal en mémoire, accès aux versions initiales et aux deux propositions, arbitrage explicite et vérification après nouvelle livraison |

Les tests de [rechargement](../tests/unit/external-vault-sync.test.js), de [ciblage Rust](../src-tauri/src/vault_view.rs) et de [brouillon dans Chromium](../tests/e2e/features.spec.js) couvrent le retrait de la première fiche, la consultation tardive, les fiches jumelles, le renommage d’une étiquette et le rejet d’un ancien formulaire sans remplacement de la saisie.

Les échecs reproduits avant correction concernaient le changement de cible, l’instabilité de la filiation ancienne, la restauration de jumeaux, les références périmées et le rapprochement de variantes incompatibles à l’import.

### Exécutions locales

| Vérification | Résultat observé |
| --- | --- |
| `pnpm check --offline --locked -- --test-threads=6` | Compilation réussie, 256 réussites, 0 échec, 5 tests natifs ignorés par défaut. Les 16 simulations sont comprises dans ce total. Le contrôle final de deux imports successifs conserve les six variantes de trois paires incompatibles. |
| `pnpm test:unit` | 116 réussites, 0 échec, 0 ignoré |
| `python -B tests/test_tauri_static_app.py` | 9 réussites, notamment la séparation des permissions IPC |
| `pnpm web:build --outDir <dossier temporaire>` | Réussite. Vite signale des fichiers JavaScript de plus de 500 ko après minification. |
| Playwright avec ponts simulés, Chromium local, hors fichier visuel | 158 réussites sur 159. Dans [le test d’aide à l’import](../tests/e2e/workflows.spec.js#L483), un élément attendu n’est pas devenu visible pendant l’exécution groupée. Le même scénario a réussi 3 fois sur 3 en isolation avec `--repeat-each=3`, sans modification. La cause n’est pas établie. |
| Playwright, [suite visuelle](../tests/e2e/visual.spec.js) lancée depuis un dossier temporaire | 7 réussites sur 7. Les scénarios couvrent notamment les thèmes clair et sombre. |
| `git diff --check` et `rustfmt --check` du module hors ligne | Réussite |

Les essais Playwright ont utilisé une configuration temporaire, une adresse de bouclage, la résolution des hôtes externes bloquée dans Chromium et les scripts de test du dépôt. Les tentatives interrompues pour navigateur absent du profil isolé ou arrêt bloqué du serveur de prévisualisation sont exclues du décompte. La reprise a utilisé le Chromium déjà installé et un serveur statique dans le processus de test. Les deux lots totalisent 165 réussites sur 166 au passage groupé. Chaque scénario a réussi au moins une fois.

Les cinq essais ignorés portent sur le trousseau natif, la reprise Windows après confirmation, le presse-papiers Windows, Windows Hello et WebView2. Cargo a copié des fichiers du cache incrémental lorsque les liens physiques étaient indisponibles. Pour rejouer uniquement les seize simulations Rust, utiliser `pnpm check --offline --locked --lib -- store::offline` avec les dépendances présentes dans le cache.

## 7. Limites et décisions à réserver à une autorisation ultérieure

- **Portée des identités**. Une même copie ancienne scellée produit les mêmes filiations. Deux anciennes copies déjà réécrites indépendamment sans filiation commune ne permettent pas de prouver que leurs fiches se correspondent. Les dates initialement absentes restent estimées jusqu’à la première écriture. Les imports tiers ne reconstituent pas une identité Clave. Les doublons d’identifiants qui seraient déjà inscrits dans un document endommagé ne sont pas réparés automatiquement. La sélection ambiguë est abandonnée.
- **Objets reliés**. Les identifiants des espaces, des étiquettes et des champs personnalisés sont fournis par les scénarios. Le format réel nomme encore les espaces et les étiquettes par leur texte. Les suppressions en cascade, la fusion de catalogues complets, la restauration groupée et les regroupements de doublons n’ont pas de protocole transactionnel entre appareils. Les cibles des anciennes commandes portant sur l’historique et la corbeille restent distinctes des cibles de fiches actives.
- **Durabilité**. Le modèle permet de rejouer toutes les opérations tant que le jeu d’essai existe. Il ne préserve pas un conflit réel à travers un arrêt du processus. Les tests de réouverture concernent les magasins chiffrés et les données de fiches. Le redémarrage du moteur est simulé en mémoire. Aucun essai physique multi-appareil, aucune reprise après panne du futur journal et aucune qualification réseau.
- **Modification envisagée, non réalisée**. Pour une reprise durable, il faudrait lier à chaque coffre les identités de catalogue, les compteurs, les opérations en attente, leurs dépendances, les marqueurs de suppression et les variantes encore nécessaires à la résolution. Un futur document chiffré versionné pourrait publier ces informations avec les fiches en une seule écriture. Il imposerait une migration, une politique pour les anciens clients et des tests de restauration et de taille. Une autre solution serait un fichier compagnon chiffré. Il exigerait un protocole de reprise pour éviter un décalage entre les deux fichiers après panne, copie, restauration ou rotation. Conserver le modèle en mémoire évite ces modifications mais exclut la reprise durable.
- **Avant tout raccordement**. Décider du traitement des anciennes filiations ambiguës, de la durée de conservation des suppressions au-delà de la corbeille locale, des limites de taille, de la présentation des conflits et de l’interdiction du remplissage tant qu’une valeur nécessaire reste ambiguë. Toute modification du format ou de la persistance nécessite une décision explicite.

La phase 3.2 reste hors périmètre. Aucun commit ni envoi Git n’a été effectué.
