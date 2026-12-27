# Clave Cloud · Finalisation locale de l’infrastructure

> Document historique. Le [rapport de reprise et d’audit de la passerelle](phase-3-3b-reprise-et-audit-passerelle.md) précise les versions effectivement appliquées et celles à écarter. Les liens ci-dessous suivent les fichiers déplacés.

26 décembre 2026 · Phase 3.3A.2 · Clave 0.3.9 · Windows x64

**Bilan** — Le banc local fait passer des propositions signées en Rust par le code de la passerelle, les transactions du registre et les politiques PostgreSQL. Il archive un document v6 synthétique chiffré par Rust et vérifie les sept dates et le refus des copies altérées. Le bureau ne synchronise toujours pas de coffre. Aucun appel au projet Supabase, aucune migration distante, aucun déploiement, aucune sauvegarde réelle. Aucun ajout à l’index Git, commit, push, branche distante, release ou publication.

Voir la [politique de sauvegarde](phase-3-3a-2-politique-sauvegardes.md) et le [plan de mise en service](phase-3-3b-plan-deploiement.md).

## 1. Point de départ et portée

L’état Git initial indiquait `main` en avance d’un commit et de nombreuses modifications locales. Le module Cloud Rust, les écrans de compte, les rapports et les propositions SQL du registre existaient déjà sans suivi Git. Les changements de cette phase ont été limités au périmètre indiqué en fin de rapport. Le numéro de version, la publication, les options cryptographiques du magasin local, le PDF, l’interface et le parcours de connexion sont inchangés.

Le [relevé antérieur](audit-supabase-2026-12-26.md), la [préparation 3.3A](phase-3-3a-preparation-infrastructure-supabase.md), les [décisions](decisions-securite-phase-3-3.md) et la [revue du protocole](revue-cryptographique-phase-3-3.md) constituent les références historiques. L’inventaire distant n’a pas été répété. Les données suivantes restent donc à distinguer de l’état testé localement.

| Sujet | Dernière observation disponible ou constat dans le code |
|---|---|
| Projet unique | `app-mdpClave`, `bpedafhgfqaqunldmoxi`, `eu-west-1`, Free, PostgreSQL 17.12. La destination Auth est cohérente avec [transport.rs](../src-tauri/src/cloud/transport.rs). |
| Migration connue comme déployée | [20261220193234](../supabase/migrations/20261220193234_clave_cloud_vaults.sql). Un coffre au maximum par compte, `owner_id` primaire avec cascade depuis Auth, `revision` positive et `ciphertext` non vide. RLS activée et forcée. Zéro coffre lors de l’audit. Aucune écriture API. |
| Notifications | Le déclencheur s’appelle `clave_vault_changed`. Il appelle `clave_internal.notify_vault_change()`. L’événement s’appelle `vault_changed` et le message d’origine était vide. La seconde politique porte sur `realtime.messages`, sur une table différente de celle des coffres. |
| Registre | Les migrations locales [20261226144307 (version déployée)](../supabase/migrations/20261226184431_clave_device_registry.sql) et [20261226144308 (archive refusée)](../supabase/archives/20261226144308_clave_device_transactions.sql) avaient déjà les cinq tables, les contraintes d’identité et trois fonctions réservées au vérificateur. Leur état intermédiaire fermait les deux lectures. Elles ont été conservées pour pouvoir rejouer leurs tests historiques. |
| Clients | [React](../src/components/cloud/CloudAccount.jsx) appelle les [commandes Tauri](../src-tauri/src/lib.rs). Les facteurs du compte affichés sont des facteurs TOTP. L’identité de synchronisation est distincte. Le [protocole Rust](../src-tauri/src/cloud/devices/protocol.rs) inclut déjà clés, signatures, preuve de possession, lots, têtes épinglées et rotation. Aucun endpoint de synchronisation câblé au bureau. |
| Sauvegardes et infrastructure | Aucun bucket, aucune fonction Edge, aucune archive opérationnelle de coffre ni restauration de projet disponible dans le relevé. Extensions présentes à l’époque, `plpgsql`, `pgcrypto`, `uuid-ossp`, `supabase_vault` et `pg_stat_statements`. Absence de `pg_cron` et `pg_net`. Supabase Vault est distinct du coffre Clave. |

## 2. Séparation des droits

La [migration de passerelle (ancienne proposition archivée)](../supabase/archives/20261226192907_clave_gateway.sql) complète les deux migrations locales existantes. **Ne pas appliquer les deux propositions du registre isolément.** Le plan 3.3B détaille la livraison sans interruption de lecture.

### Lecture du chiffré et isolation des comptes

Le rôle `authenticated` peut lire le document de son compte sous la condition `owner_id = (select auth.uid())` et `is_anonymous = false`. Un rôle anonyme, un sujet absent ou un autre compte ne doivent rien obtenir. Un filtre arbitraire envoyé par le client ne modifie pas le propriétaire de la session. Une politique restrictive répète la frontière propriétaire et des restrictions bloquent insertion, mise à jour et suppression même en présence d’une politique permissive supplémentaire. RLS reste forcée.

Cette décision permet à un poste encore en attente de télécharger les octets. Le document complet, y compris les emplacements de clés locaux, passe dans une enveloppe de synchronisation. Une session seule ne fournit ni cette clé ni la clé du coffre. Une signature par lecture aurait empêché le téléchargement préalable. Le compromis accepté expose à un compte compromis la taille, la chronologie et les octets chiffrés. Une session propriétaire AAL1 ou un jeton encore valable après déconnexion peut conserver ce droit. Ce choix dépend de l’interdiction de publier un conteneur local brut et du maintien des opérations sur les clés derrière preuve d’appareil.

RLS applique l’isolation même à une requête qui oublie son filtre de compte. Les droits SQL réduisent encore les opérations accessibles. Une fonction privilégiée, un superutilisateur ou une clé de service exigent une frontière de confiance distincte. Voir les [principes RLS](https://supabase.com/docs/guides/database/postgres/row-level-security). Les essais utilisent deux utilisateurs, un rôle `service_role BYPASSRLS`, une politique permissive concurrente et des droits accidentels accordés en transaction puis annulés.

### Registre privé

Sur les cinq tables de `clave_internal`, RLS est activée et forcée. La politique `registry_account` concerne `clave_registry_writer`, sans connexion ni contournement RLS. Elle filtre le propriétaire et le non-anonymat, en lecture et en écriture. Les rôles API et `clave_verifier` n’ont pas d’accès direct. Les requêtes du vérificateur passent par des fonctions limitées, à chemin de recherche vide, dont la portée est contrôlée par propriétaire, projet et coffre.

| Table | Autorisation et contraintes |
|---|---|
| `device_heads` | Une tête par propriétaire, identifiant de coffre unique. Le verrou transactionnel et le parent exact sérialisent les décisions. L’archiviste reçoit uniquement propriétaire, coffre et époque via une politique de lecture distincte. |
| `devices` | Identités et publiques uniques par périmètre, rôle effectif uniquement après admission. Le membre peut renommer son poste. L’administration exige le rôle actif de l’auteur enregistré. |
| `device_requests` | Demande autonome signée, nonce unique, durée de 300 s, au plus une demande ouverte par candidat. Le rôle souhaité est engagé par la signature. L’acceptation ou le refus le consomme. Une rotation annule les demandes en attente. |
| `device_entries` | Journal en ajout seul pour le rôle d’écriture. L’historique est servi à un appareil actif avec preuve signée et tête antérieure vérifiable. Aucun endpoint de création de racine. |
| `device_envelopes` | Remplacement du lot courant sous le même verrou que la décision. Le lot complet ordonné permet au client de recalculer l’engagement. Chaque destinataire ne peut ouvrir que sa propre enveloppe. Un candidat en attente et un poste révoqué n’ont pas accès au lot. |

Les index composites commencent par le propriétaire et le coffre. Les clés des requêtes, décisions, destinataires et auteurs ainsi que les index partiels et de clés étrangères sont déjà présents. Le nouveau défi a un index de session, les points ont une clé par périmètre et jour. Les plans locaux montrent des `InitPlan` sur les deux lectures avec appels Auth en sous-requêtes. Le précédent avertissement de performance Supabase devra être vérifié sous charge avec les paramètres réels, particulièrement sur le canal et le balayage des sources à archiver. Aucun index global ajouté aux tables gérées par Supabase.

### Administrateurs et révocation

Plusieurs administrateurs peuvent coexister. Une signature de candidat crée une demande sans droit. Un administrateur actif vérifie localement la comparaison indépendante et la réponse au défi, confirme le rôle puis signe la décision et l’engagement du lot. Un refus est également signé. L’auteur d’une révocation doit être administrateur et différent de la cible. La sérialisation des parents empêche deux administrateurs de se retirer simultanément. Le dernier ne peut pas se retirer lui-même. Une perte physique du dernier administrateur peut laisser des membres capables d’ouvrir leur copie sans pouvoir administrer le registre.

La révocation augmente l’époque et exclut le poste du nouveau lot. Le protocole local génère une clé fraîche. Le serveur ne peut garantir à lui seul la qualité de ce renouvellement. Il faut publier les futures révisions sous la nouvelle clé. Aucun mécanisme ne retire les anciennes clés, les copies déjà obtenues ou les données déjà déchiffrées d’un poste compromis. Si tous les appareils autorisés et toutes les copies exploitables disparaissent, les données Cloud peuvent devenir définitivement irrécupérables. Aucune récupération supplémentaire, aucun QR, code d’appairage ou fichier de secours Cloud. Le code de coffre de 160 bits reste unique, présenté en deux parties dans le PDF et réservé à son usage local.

## 3. Une passerelle Edge, deux niveaux de contrôle

[clave-gateway](../supabase/functions/clave-gateway/index.ts) regroupe les opérations nécessitant la même authentification, la même preuve de requête et la même transaction. La création quotidienne se fait dans PostgreSQL. L’ouverture du coffre, l’encapsulation des clés de synchronisation, la comparaison indépendante, la fusion et la restauration locale restent en Rust. Aucun déchiffrement de coffre dans la fonction. Aucun secret serveur transmis à React ou au bureau.

### Contrat HTTP préparé

- Uniquement `POST /functions/v1/clave-gateway` ou son chemin interne `/clave-gateway`, sans paramètres de requête, JSON UTF-8 compact ordonné, sans compression, au plus 512 Kio. Jeton Bearer obligatoire. Le [traitement HTTP](../supabase/functions/clave-gateway/gateway.js) lit le flux avec une limite réelle avant décodage. Il refuse les clés dupliquées et les formes ambiguës par resérialisation stricte.
- La passerelle demande à Auth de valider le jeton via `GET /auth/v1/user` sur l’origine fixée. Elle compare utilisateur, sujet, émetteur, audience, rôle, confirmation d’adresse, facteur TOTP vérifié, expiration, identifiant de session, AAL2 et [méthodes d’authentification](https://supabase.com/docs/guides/auth/jwt-fields) mot de passe et TOTP. Elle refuse la récupération. Aucun identifiant propriétaire ni rôle provenant du corps ou des métadonnées du profil.
- La connexion SQL dédiée vérifie le certificat et le nom de la base. Les paramètres de connexion sont côté serveur. `BEGIN`, délais locaux, `SET LOCAL ROLE clave_verifier` et contexte restreint avec `set_config(..., true)` précèdent les appels paramétrés. `session_active()` recoupe session, propriétaire, AAL, échéance éventuelle et expiration du jeton. Cette fonction de lecture booléenne du schéma Auth est la seule nouvelle fonction de vérification exécutée sous le propriétaire de migration. La capacité de fixer les déclarations SQL est réservée à la passerelle. Une fuite de son login compromettrait cette frontière. Aucun usage de `service_role`.
- Pour obtenir un défi, le corps contient `op` égal à `challenge`, puis `vault`. La réponse contient `nonce`, UUID aléatoire valable 60 secondes. Seul le dernier défi de la session pour ce coffre reste utilisable. Le compte doit déjà avoir une tête dans ce projet. Le défi ne confère aucun droit.
- Les autres requêtes contiennent dans l’ordre `op, vault, actor, nonce, head, data, signature`. Les UUID de transport sont canoniques en minuscules. La tête est l’objet `number, hash`. Les octets de protocole sont des tableaux d’entiers entre 0 et 255. La [signature ECDSA P-256/SHA-256](../supabase/functions/clave-gateway/protocol.js) de 64 octets porte sur l’encodage v1 du domaine `transport` et du tuple `[POST, /clave-gateway, scope, session_id, actor, nonce, head, op, data]`. Les deux premières valeurs sont des chaînes constantes. Le périmètre est reconstruit en ordre projet, compte et coffre. Le corps utile est donc signé intégralement, sans inclure la signature elle-même.

| Opération | Données et résultat attendu |
|---|---|
| `history` | `null`. Retourne `entries` dans l’ordre si l’auteur est actif et le témoin fourni appartient à cette chaîne. Le poste doit vérifier de nouveau toutes les signatures et sa tête épinglée. |
| `batch` | `null`. Retourne `envelopes` pour la tête courante, aux appareils actifs. |
| `append` | Objet `entry, distribution, challenge`. Les deux derniers champs sont nuls hors cas requis. Autorise `Request`, `Rename`, `Grant`, `Refuse` et `Revoke`. Retourne la nouvelle tête `number, hash` après validation SQL. |
| `points` | `null`. Liste les métadonnées des dates vérifiées accessibles à l’administrateur actif. Le champ `document` reste nul. |
| `point` | Date UTC canonique `AAAA-MM-JJ`. Renvoie dans `points` une copie avec le document en base64, SHA-256 hexadécimal, révision et époque décimales sous forme de chaînes. Le client vérifie les octets avant toute ouverture. |

Le [vérificateur](../supabase/functions/clave-gateway/protocol.js) utilise les clés publiques issues de la projection SQL verrouillée, sauf l’auto-signature de demande. La validation de la publique ML-KEM-768 s’appuie sur la bibliothèque, sans ouvrir l’enveloppe. Les signatures d’entrée et de transport sont distinctes. Un `Grant` requiert aussi le défi signé par l’administrateur, son empreinte recalculée et la réponse signée du candidat. Le lot complet est engagé par son empreinte et ses destinataires sont vérifiés en SQL. Le serveur n’apprend pas le secret de possession. Le contrôle final du secret attendu appartient à l’administrateur Rust.

`take_challenge` verrouille la tête et retire le défi dans la transaction. La vérification cryptographique et l’action ont lieu avant validation. Aucun appel Auth sous verrou. Un succès consomme le défi, une erreur annule la transaction et ne rend aucune donnée accessible. Un défi encore valide après annulation peut être représenté jusqu’à son expiration. Un nouvel appel de défi l’invalide. Prévoir des limites d’abus avant exposition. Les statuts sont 400 pour entrée refusée, 401 pour session non validée, 403 pour refus ou transaction rejetée et 503 pour connexion indisponible ou validation incertaine. Dans ce dernier cas, relire la chaîne avant toute autre proposition. Pas de cache, de corps ou d’erreur brute dans les journaux applicatifs.

## 4. Realtime et reprise

Le corps de la fonction de notification est remplacé sur place. Un seul déclencheur après insertion ou mise à jour envoie un Broadcast privé vers `clave:<owner_id>`. La charge utile est réduite à un objet tel que `{"revision":"42"}`. La chaîne évite toute perte de précision pour un `bigint`. Aucun chiffré ou contenu de fiche. La révision donne une indication, jamais une autorisation de lecture ni une preuve de fraîcheur.

La politique sur `realtime.messages` compare l’extension, le sujet demandé par `realtime.topic()`, le sujet de la ligne, le sujet construit depuis `auth.uid()` et le non-anonymat. Des politiques restrictives limitent le préfixe et les mutations des clients, même si d’autres services ajoutent des accès permissifs. Le préfixe doit être réservé. Le canal est partagé par compte. Une révocation cryptographique seule n’en expulse pas un détenteur d’une session valide.

Le [contrôleur Rust](../src-tauri/src/cloud/realtime.rs) vérifie caractère privé, nom du sujet, événement et structure exacte, regroupe les doublons, autorise une lecture à la fois et garde une relance si un signal plus récent arrive pendant le traitement. Il avance seulement après confirmation locale durable. À l’abonnement, à la reconnexion, au réveil et périodiquement, le futur transport devra appeler `probe()`, relire l’état réel et réessayer après temporisation en cas de panne. Abandonner l’instance au changement de compte. Le contrôleur est testé, le client WebSocket et le minuteur de production restent à raccorder.

La [documentation Realtime](https://supabase.com/docs/guides/realtime/authorization) décrit un cache des autorisations de canal. Envoyer un nouveau JWT lors du renouvellement et fermer les canaux à la déconnexion. Les essais SQL valident la lecture qui autorise la réception. Ils ne reproduisent pas une négociation réseau. Aucun paramètre public global modifié. Auditer les autres services et tester le canal public homonyme avant activation. Conserver la table hors publication Postgres Changes.

## 5. Authentification et durcissement

### Parcours réellement observé

Le [client natif](../src-tauri/src/cloud/mod.rs) et [CloudAccount](../src/components/cloud/CloudAccount.jsx) séparent l’inscription, la connexion et la récupération. Le mot de passe envoyé à Auth est celui du compte Cloud. L’OTP e-mail à six chiffres confirme l’inscription ou traite la récupération. Lors d’une reconnexion déjà confirmée, le client demande le mot de passe puis le TOTP lorsque le compte est protégé. Il n’insère pas systématiquement un OTP e-mail à chaque reconnexion. Ce parcours existant a été conservé. Un compte sans facteur peut encore ouvrir une session de compte, sans accès à la passerelle privilégiée.

La [récupération](../src-tauri/src/cloud/mfa/recovery.rs) se limite au compte. Le drapeau de compilation `CLAVE_CLOUD_RECOVERY_OTP=1` est déjà fourni par [le lanceur](../tools/tauri.cjs) sur `pnpm tauri dev` et `pnpm dev`, avec `CLAVE_REQUIRE_CLOUD=1`. Une clé publiable valide est donc requise **à la compilation de développement**. [build.rs](../src-tauri/build.rs) filtre son format. La route de récupération est conditionnée dans [transport.rs](../src-tauri/src/cloud/transport.rs). Une compilation hors développement doit explicitement activer la récupération après vérification du modèle hébergé. Aucun réglage de release changé.

Le client borne le renvoi par adresse normalisée à 60 secondes et homogénéise les résultats d’envoi pour limiter l’énumération. L’échange requiert six chiffres ASCII, conserve les zéros initiaux, emploie le type `recovery` et refuse les autres étapes. La fenêtre locale initiale est de 3 600 s. Le serveur reste l’autorité pour l’expiration, la consommation et les quotas d’essais. La réponse d’échange consomme le flux local avant le contrôle des facteurs et de l’adresse. Le renouvellement provisoire est effacé. Il faut un TOTP déjà vérifié dans les 600 s, puis changer le mot de passe dans les 300 s. Les horloges monotone et murale couvrent la veille. Le résultat incertain et l’échec de révocation sont distingués. Une nouvelle connexion est requise après réinitialisation. Seuls les scénarios synthétiques ont été rejoués.

### Sessions et utilisation locale

Le travailleur Rust sérialise l’accès à Auth. Le stockage facultatif utilise [Credential Manager](../src-tauri/src/cloud/storage/windows.rs), [Keychain](../src-tauri/src/cloud/storage/macos.rs) ou [Secret Service](../src-tauri/src/cloud/storage/linux.rs). Le [marqueur](../src-tauri/src/cloud/storage.rs) contient un identifiant aléatoire. Le jeton d’accès reste en mémoire. Le jeton de renouvellement persistant est dans le trousseau avec son périmètre. Aucun jeton en clair identifié dans les préférences, journaux applicatifs, réponses de session React ou marqueurs du client examiné. Aucun secret réel consulté.

La reprise est suspendue avant rotation, puis réactivée après relecture du nouvel enregistrement. L’identité et le niveau requis sont contrôlés, une session révoquée ou substituée est écartée. Une indisponibilité transitoire provoque une reprise différée de 60 s. Une session incertaine ne vaut pas autorisation de la passerelle. La déconnexion locale et le verrouillage du coffre sont indépendants. Le magasin et ses opérations ne nécessitent aucune disponibilité de Supabase. L’essai Windows IPC ouvre et consulte un coffre synthétique avec Cloud non configuré.

### Points à traiter avant ouverture

| Sujet | Diagnostic issu du relevé antérieur et suite recommandée |
|---|---|
| SQL et réseau | Toutes les IP étaient admises et SSL SQL non imposé. L’API Auth utilise HTTPS indépendamment. Recenser accès directs, pool, administration et fonction. Tester la chaîne de certificats et le nom d’hôte puis imposer [SSL](https://supabase.com/docs/guides/platform/ssl-enforcement) et qualifier les [restrictions réseau](https://supabase.com/docs/guides/platform/network-restrictions) IPv4 et IPv6 sans bloquer l’administration. |
| Auth et courriel | E-mail confirmé, SMTP Resend sur `auth.clave.fr` et TOTP déjà configurés selon l’audit. OTP 3 600 s, renvoi 60 s. Le relevé indique par IP sur cinq minutes 30 vérifications de jeton, 30 demandes par route sensible et 150 connexions par mot de passe ou renouvellements. Ce sont des valeurs historiques à confronter aux [limites Auth](https://supabase.com/docs/guides/auth/rate-limits). Les chiffres de six caractères minimum serveur et 30 e-mails par heure sont plus anciens et restent à confirmer. Le client impose 12 caractères et 72 octets maximum pour un nouveau mot de passe. |
| Abus et MFA | Inscriptions ouvertes, CAPTCHA inactif, liens magiques activés côté Auth malgré leur absence du client et redirection locale. Préparer l’intégration [CAPTCHA](https://supabase.com/docs/guides/auth/auth-captcha) avant activation. Maintenir les contrôles de mot de passe, de consommation et les quotas côté serveur. Revoir alertes de sécurité et réauthentification. Un seul facteur disponible constitue un risque de blocage. |
| Offre | Confirmation e-mail, quotas, SMTP personnalisé, TOTP et rotation des jetons figurent dans le relevé Free. Configuration CAPTCHA à qualifier avec le client et le fournisseur. [Filtrage des mots de passe compromis](https://supabase.com/docs/guides/auth/password-security) et [durée absolue, inactivité, session unique](https://supabase.com/docs/guides/auth/sessions) sont documentés à partir de Pro. La durée d’accès relevée est 3 600 s avec une tolérance de réutilisation de 10 s. Aucun achat. |
| Maintenance | Version relevée `17.12.0.010` et correctif `17.12.0.012` proposé à cette date. Ne pas en déduire la dernière version disponible aujourd’hui. Revoir compatibilité des extensions, opérations DDL sur les rôles et privilèges du schéma Auth, capacité et reprise avant toute mise à niveau. |

## 6. Validation locale

| Exécution | Résultat et portée |
|---|---|
| `pnpm check --offline --locked --quiet -- --test-threads=5` | **309 réussis, 0 échec, 6 ignorés** sur 315, en 252,10 s. Copie temporaire contrôlée par empreintes, version Rust du dépôt, option OTP activée, sans configuration de compte réelle. Avertissements de code inutilisé et de copie du cache incrémental. |
| Six tests Windows précédemment ignorés, exécutés individuellement | **5 réussis, 1 échec**. Identité isolée, aller-retour du jeton dans le trousseau, redémarrage après confirmation OTP sous WebView2 avec Auth simulé, IPC hors ligne et disponibilité de Windows Hello réussis. `native_validation::windows_clipboard` s’arrête sur `CreateWindowStationW`, accès refusé, erreur Windows 5. Aucun accès au presse-papiers courant. Limitation déjà décrite en [phase 2](phase-2-cloud-report.md). |
| `pnpm test:unit` | **123 réussis, 0 échec, 0 ignoré**. Cinq tests de passerelle, dont vérification d’un transport authentique avec preuves internes altérées, session, entrée, absence de fuite et accusé SQL incertain. |
| Deno 2.5.6 | `deno check` réussi sur le point d’entrée avec dépendances locales. `deno lint` réussi sur trois fichiers. **5 réussis, 0 échec** sous `deno test --no-check --no-config tests/unit/cloudGateway.test.js`. Aucun accès Auth réel. |
| `pnpm web:build` | Réussi en dossier temporaire, 3 350 modules, 4,49 s. Avertissement de deux fragments supérieurs à 500 Ko. |
| `pnpm test:e2e` | **170 réussis, 0 échec** en 5,1 min sous Chromium avec quatre processus, pont Tauri simulé, serveur local 4188 et résolution externe bloquée. |
| `tests/sql/verify.mjs`, `registry.mjs`, `phase332.mjs` | Les trois bancs passent sous PGlite 0.6.3, moteur 19.0. Registre et phase 3.3A.2 passent aussi sur PostgreSQL natif 17.12 jetable, avec deux connexions et attente concurrente observée pour les révocations. |
| `pnpm tauri dev --no-watch --config profil.json` | Lancement confirmé par une fenêtre Clave réactive et HTTP 200 de Vite sous Windows. Copie temporaire, identifiant d’application de test, clé publiable fictive, port 1438 car le 1420 était occupé. Aucune saisie ni opération distante. Le processus d’essai a été arrêté après observation, d’où le code de terminaison forcée. |

Les premières exécutions ont fait apparaître un binaire Rust antérieur aux nouveaux tests, des erreurs d’emprunt dans les tests, un verrou de lien Windows et une incompatibilité de `legacy_access` avec les créations v6. Après correction et reconstruction, les deux tests d’archive et les deux scénarios Realtime font bien partie des 315. Le banc SQL a fait corriger les références composites à la tête. Une première tentative Playwright n’atteignait pas le serveur isolé. La suite intégrale a été relancée avec l’aperçu dans le même environnement. Les nombres du tableau sont les résultats finaux. Aucun test retiré ou nouvellement ignoré.

Les substitutions Auth et Realtime SQL sont explicites dans [hosted.sql](../tests/sql/hosted.sql) et [phase332.mjs](../tests/sql/phase332.mjs). Les permissions, transactions et déclencheurs sont exercés par PostgreSQL. Les tests fixent les défis d’une session synthétique après émission pour vérifier les signatures P-256 créées en Rust, sans exporter les clés privées. Ils emploient un vrai paquet chiffré v6 de test, une racine injectée uniquement dans les fixtures et des horodatages vieillis localement. Le contrôle d’annulation couvre une transaction interrompue, sans simuler une coupure électrique physique. Le temps de huit jours n’a pas été attendu.

### Reproduction ciblée

Exécuter depuis une copie de travail de validation sans données personnelles, après préparation des dépendances Rust. Le banc Windows ne reçoit aucun DSN. Il écoute uniquement sur la boucle locale avec une authentification éphémère. Le dossier de dépendances reste temporaire et extérieur au dépôt. L’installation pnpm peut nécessiter le registre public. La variable de vecteur doit être renouvelée avant chaque série, car les signatures de demande expirent après 300 secondes.

```powershell
$racine = (Get-Location).Path
$d = Join-Path ([IO.Path]::GetTempPath()) ("clave-332-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $d | Out-Null
pnpm --dir $d add --ignore-scripts @electric-sql/pglite@0.6.3 pg@8.16.3 @embedded-postgres/windows-x64@17.12.0-beta.19 @noble/post-quantum@0.5.4
$env:CLAVE_TEST_POINT = Join-Path $d 'point.bin'
$env:CLAVE_TEST_PUBLIC_VECTOR = Join-Path $d 'vecteur.json'
$env:CLAVE_TEST_CHALLENGE = Join-Path $d 'preuve.json'
try {
  pnpm check --offline --locked --lib store::causal::tests::archive::restoration_advances_the_clock_and_preserves_history_and_removals -- --exact
  pnpm check --offline --locked --lib cloud::devices::tests::remote_registry::verify_public_transitions_and_reject_substitutions -- --exact
  $banc = Join-Path $racine 'tests/sql/phase332.mjs'
  Push-Location $d
  try {
    node $banc $env:CLAVE_TEST_PUBLIC_VECTOR $env:CLAVE_TEST_CHALLENGE $env:CLAVE_TEST_POINT
    node $banc $env:CLAVE_TEST_PUBLIC_VECTOR $env:CLAVE_TEST_CHALLENGE $env:CLAVE_TEST_POINT --postgres
  } finally { Pop-Location }
} finally {
  $env:CLAVE_TEST_POINT = $null
  $env:CLAVE_TEST_PUBLIC_VECTOR = $null
  $env:CLAVE_TEST_CHALLENGE = $null
}
```

## 7. Périmètre des fichiers de cette phase

| Type | Chemins |
|---|---|
| Migrations ajoutées | `supabase/migrations/20261226165457_clave_gateway.sql`, `supabase/migrations/20261226165458_clave_daily_backups.sql` |
| Préparation de la tâche | `supabase/operations/planifier_sauvegardes.sql` |
| Passerelle ajoutée | `supabase/functions/clave-gateway/index.ts`, `gateway.js`, `protocol.js` dans le même dossier |
| Cloud Rust | Ajout de `src-tauri/src/cloud/realtime.rs`. Modifications de `src-tauri/src/cloud/mod.rs`, `src-tauri/src/cloud/devices/remote.rs` et `src-tauri/src/cloud/devices/tests/remote_registry.rs` |
| Magasin Rust | Ajout de `src-tauri/src/store/rotation/archive.rs`, `src-tauri/src/store/causal/restore.rs` et `src-tauri/src/store/causal/tests/archive.rs`. Déclarations des modules dans `src-tauri/src/store/rotation.rs`, `src-tauri/src/store/causal.rs` et `src-tauri/src/store/causal/tests.rs` |
| Bancs ajoutés | `tests/unit/cloudGateway.test.js` et `tests/sql/phase332.mjs` |
| Documentation ajoutée | Ce rapport, `docs/phase-3-3a-2-politique-sauvegardes.md` et `docs/phase-3-3b-plan-deploiement.md` |

## 8. Limites et prochaine phase

Le déploiement, les politiques et rôles hébergés, le pilote dans le runtime Edge géré, l’état réel des sessions, les canaux WebSocket, le planificateur et les quotas n’ont pas été éprouvés sur Supabase. Les essais interpostes physiques, Keychain macOS, Secret Service Linux, une restauration après perte d’appareils et l’effacement effectif du presse-papiers Windows ne sont pas validés. Les tests de connexion et de récupération déjà consignés n’ont pas été redemandés.

L’amorçage du premier appareil, l’obtention sûre du témoin initial, le raccordement des clients, le transport des instantanés, la publication atomique après rotation et la stratégie de reprise hors site restent ouverts. La prochaine étape est la revue des conditions du [plan 3.3B](phase-3-3b-plan-deploiement.md). Aucune autorisation de déploiement ne se déduit des résultats de ce banc.
