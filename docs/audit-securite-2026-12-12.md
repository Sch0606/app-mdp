# Clave — audit de sécurité du 12 décembre 2026

**Décision recommandée — valider la migration sur des profils de test avant diffusion.** Le code local garde AES-256-GCM et la clé aléatoire du coffre. Le changement le plus important pour les mots de passe stockés est le passage à Argon2id pour protéger cette clé. L’application contrôle également la validité du coffre avant d’accepter une session. Le canal local de l’extension chiffre désormais les identifiants dans les deux sens.

Le risque principal restant concerne le poste déjà déverrouillé. La fenêtre principale reçoit encore les accès déchiffrés. Une compromission de cette fenêtre, du compte système ou d’une extension autorisée reste susceptible d’exposer les mots de passe. Cette revue interne ne constitue pas une certification.

## Ce qui change pour les utilisateurs

1. **Avant la mise à jour**, conserver une sauvegarde chiffrée vérifiée en restauration sur un profil isolé. Conserver le kit de secours séparément. L’export des accès exclut l’historique et la corbeille. Pour préserver ces éléments lors d’un retour à l’ancienne version, il faut disposer d’un instantané protégé et cohérent du profil antérieur, application fermée.
2. **Lors de la première ouverture**, utiliser le mot de passe maître pour convertir l’ancienne enveloppe. Les mots de passe existants restent valides. Une ouverture biométrique avec la clé du coffre ne suffit pas à convertir le mot de passe. Les versions antérieures ne savent pas lire l’authentification v3 ni les sauvegardes v3.
3. **Après la migration**, vérifier plusieurs accès sur le profil de test, verrouiller, rouvrir et contrôler la restauration d’un nouvel export v3. Les sauvegardes v1 et v2 restent importables. Le kit existant demeure valide. Une régénération du kit remplace la clé de secours en usage.
4. **Avec Chrome ou Edge**, mettre à jour l’application et recharger [l’extension 0.6.0](../browser-extension/README.md) ensemble. Le protocole local v1 est refusé. Un code d’appairage valide reste utilisable.
5. Les nouveaux mots de passe maîtres et d’export demandent **8 caractères minimum**, espaces extérieurs exclus du comptage. Le délai de verrouillage par défaut est de cinq minutes. Le choix « Jamais » reste disponible. Les téléchargements d’icônes de sites sont désactivés par défaut.

## Périmètre et méthode

Base Git `18cf2e2`, avec des changements locaux déjà présents, notamment sur le remplissage des applications. La revue porte sur l’arbre de travail. Aucun changement n’a été publié, aucun coffre personnel n’a été ouvert ni migré. Les tests de chiffrement, de corruption et de récupération utilisent uniquement des données synthétiques dans des répertoires temporaires.

Au dernier inventaire avant rédaction, **252 fichiers** suivis ou non ignorés ont été recensés. Les 225 fichiers texte ont fait l’objet de recherches automatisées sur l’ensemble de leur contenu. Les 27 ressources binaires ont été classées par type. La lecture manuelle a porté en priorité sur les chemins des secrets, les changements d’état, les permissions et les échanges réseau. Elle n’a pas couvert chaque ligne des 54 612 lignes de texte.

| Zone | Textes | Binaires | Contrôle principal |
| --- | ---: | ---: | --- |
| Rust et Tauri | 33 | 4 | Chiffrement, fichiers, commandes, sessions, biométrie, remplissage, réseau |
| Interface React | 81 | 4 | Saisie, état, chargement, presse-papiers, préférences et import |
| Extension | 8 | 0 | Appairage, transport, origines, cadres, formulaires |
| Serveurs et déchiffreur | 21 | 0 | Durée de vie, limites, lecture unique, traitement dans le navigateur |
| Tests et outils | 19 | 0 | Régressions, dépendances et automatisation |
| Site et bande-annonce | 24 | 19 | Appels externes, affichage, cohérence des mentions de sécurité |
| Racine, CI, documentation et consignes | 39 | 0 | Publication, configuration et exclusions Git |

Les recherches ont inclus les secrets et la cryptographie, les écritures et le presse-papiers, les appels réseau, l’injection de contenu, l’exécution dynamique et la journalisation. Les résultats d’une recherche textuelle servent à orienter la revue. Ils ne mesurent pas le nombre de vulnérabilités.

Sont exclus les secrets, les données de coffre, les kits de secours, les fichiers d’environnement, les répertoires de compilation, les dépendances installées et les autres fichiers ignorés. Des noms réservés aux données sensibles existent à la racine du projet. Leur contenu et leur nature réelle n’ont pas été vérifiés. Si des données personnelles y sont conservées, les placer hors de l’arborescence de développement, dans un emplacement protégé, après vérification de leur sauvegarde. Les exclusions Git ne protègent pas des copies locales ou synchronisées.

## Chiffrement et migration

Le [stockage Rust](../src-tauri/src/store.rs) utilise une clé aléatoire de 256 bits distincte du mot de passe maître. AES-256-GCM protège l’ensemble du document v4, y compris les catégories, les notes, les secrets TOTP, l’historique et la corbeille. Le générateur du système produit un nonce de 96 bits par chiffrement. Le format, la version et l’algorithme sont vérifiés avec les données associées authentifiées. La taille et les dates du fichier restent observables. Ce choix suit les principes de [stockage cryptographique de l’OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Cryptographic_Storage_Cheat_Sheet.html).

| Élément | État observé avant intervention | État du code livré |
| --- | --- | --- |
| Données | Coffre scellé v4, anciennes structures encore lisibles | v4 conservé. Une fois l’authentification v3 en place, absence, troncature et rétrogradation sont refusées |
| Clé maître | Enveloppe PBKDF2-HMAC-SHA-256 à 600 000 itérations, anciens coûts possibles | Enveloppe v3 Argon2id v19, 65 536 Kio, 3 passes, 4 voies, sel aléatoire de 16 octets, sortie de 32 octets |
| Récupération | Clé aléatoire de 160 bits, enveloppe distincte | Nouveau kit sous Argon2id. L’ancien emplacement PBKDF2 est converti lors de son utilisation ou de son remplacement |
| Sauvegardes | Exports v2, lecture des anciens formats | Export v3 sous Argon2id et AES-GCM. Lecture v1/v2 conservée, fusion des accès à l’import |
| Mot de passe | Minimum de 8 caractères dans les anciens formulaires | Minimum de 8 points de code Unicode à la création, au changement, à la récupération et pour les nouveaux exports |

Le profil mémoire correspond à la seconde recommandation de la [RFC 9106, section 4](https://www.rfc-editor.org/rfc/rfc9106.html#section-4). Son coût mémoire augmente celui des essais hors ligne. Les paramètres modernes sont fixés par le code. En lecture historique, les limites sont de 100 000 à 5 000 000 d’itérations PBKDF2 et de 16 à 64 octets de sel. Voir également les [recommandations OWASP sur la dérivation](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html).

Le minimum de 8 caractères a été rétabli après l’audit. Pour protéger le coffre, privilégier une phrase de passe plus longue, unique et difficile à deviner.

Chaque nouvel emplacement lie le rôle maître ou récupération, la version, le profil et le sel au chiffrement authentifié. La nouvelle enveloppe est écrite après validation des données. Le test de migration compare le fichier v4 avant et après l’opération, octet pour octet. Les anciens formats de données qui ne scellaient pas l’ensemble du document sont convertis en v4. L’authenticité historique des métadonnées autrefois stockées en clair reste impossible à établir rétrospectivement.

Les écritures passent par un fichier temporaire privé dans le même dossier, une synchronisation puis un remplacement atomique par fichier. À la première configuration, une enveloppe provisoire `auth.pending` permet de reprendre après interruption. Une enveloppe en attente ne devient définitive à la reprise qu’après ouverture authentifiée du coffre scellé. Une coupure avant affichage du kit peut nécessiter d’en générer un nouveau. Les limites de lecture sont de 16 Kio pour l’authentification, 256 Mio pour le coffre et 32 Mio pour les imports et sauvegardes. Vérifier la taille des profils volumineux avant déploiement.

**Limite de révocation.** Le changement de mot de passe et la migration conservent la clé des données. Un ancien exemplaire de l’enveloppe et le secret correspondant peuvent donc encore permettre de lire des données protégées par cette même clé. Un ancien état complet et authentique peut aussi être restauré sans détection de son ancienneté. En cas de compromission avérée, prévoir une nouvelle clé de coffre et renouveler les identifiants concernés.

## Constats et corrections par priorité

La priorité indique l’impact potentiel avant correction pour un gestionnaire de mots de passe. Elle ne constitue pas un score CVSS ni la preuve d’une exploitation.

| Priorité | Risque constaté | Modification et preuve |
| --- | --- | --- |
| Élevée | Coût des essais hors ligne et paramètres lus dans des fichiers externes | Argon2id, profils bornés, authentification des rôles et test de référence indépendant avec Node.js |
| Élevée | Session ouverte ou mot de passe modifié avec des fichiers incohérents | Validation préalable de la clé avec les données, refus des fichiers altérés, tests de mélange de coffres et de reprise après interruption |
| Élevée | Fenêtre de suggestions disposant d’une surface de commandes trop large | [Permissions explicites](../src-tauri/permissions/clave.json) par fenêtre. Les suggestions disposent de quatre commandes applicatives et de l’écoute des événements. Un test contrôle la séparation et la couverture de toutes les commandes |
| Élevée | Connexion locale authentifiée avec des identifiants en clair et des réponses non authentifiées | Protocole v2 obligatoire, chiffrement et authentification des requêtes métier et des réponses réussies. Tests de rejeu, altération, changement de route, de défi et de sens |
| Élevée | Remplissage trop permissif sur des sites apparentés et conservation de propositions entre origines | Hôte et port vérifiés, exceptions explicites, origine fournie par le navigateur, cadres tiers refusés, contrôles du champ juste avant insertion, suppression des propositions à la fermeture de l’onglet |
| Élevée | Verrouillage dépendant des minuteries du navigateur et réponses arrivant après fermeture | Échéance contrôlée en Rust, invalidation des opérations liées à une ancienne session, tests d’expiration, de retour biométrique et de sauvegarde tardive |
| Variable | Dépendances visées par des avis RustSec | Mise à niveau et nouvelle analyse du fichier de verrouillage. Détail ci-dessous |
| Moyenne | Copies de secrets en mémoire, champs et caches conservés inutilement | Effacement ciblé en Rust et JavaScript, suppression des caches de préfixes de fuite entre vérifications, remise à zéro des champs de récupération |
| Moyenne | Divulgation de la liste des sites par les icônes et téléchargements non maîtrisés | Téléchargement sur option, suppression des services tiers de repli, validation des destinations et plafonds de réponse |
| Moyenne | Saturation des serveurs, limitation de débit indisponible, données laissées affichées | Corps lus par blocs et bornés, capacités limitées, refus du Worker si le limiteur manque, fermeture des vues de partage, empreintes vérifiées |
| Moyenne | Exposition de fichiers de développement et permissions de publication trop larges | Répertoires Vite restreints, exclusions de secrets et kits, réduction des droits GitHub, suppression de la persistance des identifiants de récupération du code |

### Sessions, mémoire et interface

Dans [le backend](../src-tauri/src/lib.rs) et [l’interface](../src/App.jsx), les réponses tardives de plusieurs opérations sont écartées après verrouillage. Une lecture par l’extension ne prolonge pas l’échéance. Le traitement natif vérifie l’expiration à l’accès et une tâche périodique referme la session. Les cinq premiers échecs de vérification déclenchent ensuite un délai exponentiel de 1 à 300 secondes. Le compteur est partagé par les actions de vérification concernées et disparaît au redémarrage du processus. Il ne limite pas les essais sur des fichiers copiés.

Les commandes de gestion du remplissage et de protections sensibles exigent une session ouverte. Les droits de la fenêtre principale et de celle de suggestions sont séparés selon le [modèle de capacités de Tauri](https://v2.tauri.app/security/capabilities/). La politique de sécurité du contenu limite notamment les scripts, les images, les formulaires et les connexions de la vue web.

Les clés, les blocs mémoire Argon2, plusieurs tampons de déchiffrement, d’import et de partage sont effacés explicitement. Les structures désérialisées, chaînes JavaScript, copies IPC, fichiers d’échange, historiques du presse-papiers et sauvegardes système ne bénéficient pas tous de cette garantie. Les permissions de fichier privées sous Unix et les droits hérités du répertoire sous Windows dépendent également de la configuration du poste.

### Extension et connexion locale

Le [serveur Rust](../src-tauri/src/autofill/channel.rs) et [le module Web Crypto](../browser-extension/channel.js) utilisent le code aléatoire d’appairage existant. Un défi à usage unique et les signatures HMAC-SHA-256 authentifient l’échange. [HKDF-SHA-256](https://www.rfc-editor.org/rfc/rfc5869.html#section-2) dérive une clé par direction avec des contextes séparés. AES-256-GCM emploie un IV aléatoire de 12 octets et authentifie la route. Les erreurs génériques, les routes, les tailles et les horaires restent observables. Le protocole est spécifique au projet et mérite une revue indépendante. Il ne garantit pas la confidentialité des anciennes captures si le code d’appairage est compromis ultérieurement.

Le stockage de l’extension est limité aux [contextes de confiance de Chrome](https://developer.chrome.com/docs/extensions/reference/api/storage). Le code d’appairage reste stocké localement sur le poste et dans le profil du navigateur. Les propositions ont une durée de validité contrôlée à la lecture. Une donnée expirée peut subsister dans le stockage de session jusqu’au nettoyage ou à la fermeture de l’onglet. Les équivalences d’hôtes sont limitées, notamment pour les hébergements mutualisés, avec des exceptions de connexion pour Google, Microsoft et Apple.

### Réseau et partage

- Les [téléchargements d’icônes](../src-tauri/src/safe_fetch.rs) contrôlent le schéma HTTPS, le port, les adresses résolues, les redirections et la taille. L’activation de cette option révèle toujours l’adresse IP aux sites contactés. Le serveur de partage choisi par l’utilisateur a sa propre validation HTTPS avec exception locale de développement.
- La vérification volontaire des fuites adresse uniquement cinq caractères du hachage SHA-1 par préfixe à Have I Been Pwned. La comparaison est locale. Les entrées sont libérées avant le premier appel. Les requêtes suivantes s’arrêtent au verrouillage. Une requête déjà envoyée ne peut pas être rappelée. L’adresse IP et les préfixes restent visibles du service.
- Le serveur Node limite par défaut à 1 024 le nombre de partages en attente. Le Worker compte les octets réellement lus jusqu’à 16 Kio et répond 503 si la limitation de débit est indisponible. Ce choix privilégie la protection du service au prix d’une indisponibilité possible.
- Le partage conserve une clé aléatoire dans le fragment du lien. La possession du lien complet suffit à la lecture. Le serveur ne reçoit normalement que le chiffré, mais un serveur compromis pourrait modifier la page chargée par le destinataire. Pour les accès sensibles, utiliser le [déchiffreur indépendant](../share-server/offline/dechiffreur-clave.html) et contrôler [l’empreinte](../share-server/README.md) par un canal de confiance distinct. Le script et le style intégrés sont épinglés par empreinte. La page effectue toujours une requête pour récupérer le contenu.

## Dépendances et chaîne de livraison

- L’analyse initiale du verrou Rust a remonté **20 avis** concernant neuf paquets, dont les bibliothèques de TLS, URL, XML, JSON et archives ZIP. Ce décompte concerne les versions résolues, toutes cibles confondues. Il ne démontre pas vingt chemins exploitables dans Clave.
- Après mise à niveau, `cargo-audit 0.23.0` signale **0 vulnérabilité connue** et **4 avertissements de maintenance**. Révision locale de la base RustSec utilisée pour le dernier contrôle, `9af89d8dc6de`. Les versions résolues incluent Tauri 2.13.0, le module de mise à jour 2.14.1, rustls 0.23.49, url 2.5.9, quick-xml 0.41.0 et 0.42.0, zip 9.9.0.
- Les avertissements concernent `chrono 0.4.45` (RUSTSEC-2026-0543), `zbus_names 4.3.4` (RUSTSEC-2026-0371), `zvariant 5.15.0` (RUSTSEC-2026-0370) et `zvariant_derive 5.15.0` (RUSTSEC-2026-0372). Suivre les dépendances qui les introduisent et tester les remplacements sur les plateformes concernées.
- `pnpm audit` à la racine et `npm audit --package-lock-only --ignore-scripts` sur le verrou existant du Worker n’ont signalé aucune vulnérabilité connue. Le serveur Node de partage n’ajoute pas de dépendance d’exécution.
- La [CI](../.github/workflows/ci.yml) relance les audits et les contrôles statiques lors des envois et demandes de fusion. Le [workflow de publication](../.github/workflows/release.yml) isole la valeur du tag dans une variable d’environnement et réserve l’écriture au travail de production des livrables. Les deux fichiers YAML ont été analysés localement. Aucune exécution distante ni signature de version n’a été lancée.

## Résultats de validation

| Vérification locale | Résultat final |
| --- | --- |
| `pnpm check` sur Windows | 136 tests Rust réussis |
| `pnpm test:unit` | 81 tests JavaScript réussis |
| `pnpm test:e2e` | 79 scénarios Playwright réussis avec pont Tauri simulé |
| `python -B tests/test_tauri_static_app.py` | 5 contrôles réussis |
| `pnpm web:build` | Succès. Deux fichiers JavaScript dépassent 500 ko après minification |
| Démo Vite et Chromium | Passage sombre, clair, sombre vérifié. Chargement de l’extension dans un profil temporaire et page d’options vérifiés |
| Partage | Serveur Node testé localement. Worker assemblé et exécuté avec D1 simulé. Création, première lecture, refus d’une deuxième lecture et absence de limiteur contrôlés |
| Déchiffreur autonome | Exécution locale sous Chromium avec la politique de sécurité active. Concordance des empreintes et contrôles de déchiffrement automatisés |
| Cohérence du dépôt | `git diff --check` sans erreur |

Les **301 tests et contrôles** des quatre premières lignes incluent la dérivation Argon2id comparée à une implémentation indépendante, la compatibilité des sauvegardes historiques, l’altération d’enveloppes, la reprise d’une première configuration interrompue, la migration d’un coffre v4, la récupération et des vecteurs cryptographiques communs à Rust et Node.js. Le contrôle de récupération vérifie également que les champs sont effacés à la suite d’un échec. Trois scénarios ont expiré lors d’une exécution Playwright simultanée avec une reconstruction du dossier servi. La relance complète isolée a réussi sans assouplissement des assertions ni des délais.

## Risques résiduels et prochaine décision

| Ordre | Action recommandée | Critère de validation |
| --- | --- | --- |
| 1 — Avant diffusion | Répéter la migration, la récupération, la restauration et le retour arrière sur des profils synthétiques représentatifs, y compris les gros coffres. Tester la coupure du processus, le disque plein et les refus d’écriture | Aucune perte d’accès, données initiales récupérables, prise en charge documentée des cas d’échec |
| 2 — Avant diffusion | Tester les applications natives Windows et macOS, les vrais trousseaux biométriques, les permissions Tauri et un cycle complet avec Chrome et Edge. Vérifier également Linux pour les fonctions prises en charge | Expiration, veille, verrouillage système, ancien enrôlement et retour d’une demande biométrique vérifiés sur les cibles réelles |
| 3 — Priorité élevée | Réduire les données envoyées par la commande `charger` à la vue web. Isoler la copie, le remplissage et la génération TOTP dans des opérations ciblées | Une liste ouverte ne contient plus l’ensemble des mots de passe et secrets TOTP dans la mémoire JavaScript |
| 4 — Priorité élevée | Faire examiner le protocole local et les migrations par un tiers, protéger le code d’appairage avec le trousseau système et étudier la messagerie native | Vérification indépendante des échanges, du renouvellement et de la révocation, y compris après compromission du profil |
| 5 — Confidentialité durable | Prévoir une rotation complète de la clé de données et une détection des retours à un état ancien. Définir la politique d’effacement de l’historique par identifiant stable | Un ancien secret révoqué ne déchiffre plus les données récentes. Une suppression définitive a un effet documenté sur les anciennes versions |

Vider la corbeille peut laisser des versions antérieures dans l’historique chiffré. Aucune purge rétroactive des historiques ou des sauvegardes n’a été effectuée. L’effacement physique de copies sur SSD, dans les sauvegardes système ou dans des services de synchronisation ne peut pas être garanti par Clave.

Les essais réalisés ne couvrent pas les invites biométriques réelles, les plateformes macOS et Linux, le cycle complet d’appairage entre une application installée et un navigateur réel, la production Cloudflare D1, la signature des binaires ou un audit externe. Les conclusions portent sur le code et sur les vérifications décrites ici.
