# Clave Cloud · Phase 3.3A · Préparation de l’infrastructure Supabase

> Document historique. Le [rapport de reprise et d’audit de la passerelle](phase-3-3b-reprise-et-audit-passerelle.md) précise les versions effectivement appliquées et celles à écarter. Les liens ci-dessous suivent les fichiers déplacés.

26 décembre 2026 · Clave 0.3.9 · Propositions locales, sans déploiement.

**Bilan.** Le contrat Rust, les migrations et le banc local permettent d’examiner l’admission et la révocation d’appareils à partir d’une racine de test. L’application continue de fonctionner localement. Aucun registre distant actif, aucun flux de synchronisation, aucun appareil fictif affiché. L’accès direct actuel du compte au chiffré est incompatible avec l’exigence d’une preuve d’appareil. Sa fermeture est proposée dans la première migration, sans effet sur le projet hébergé.

Voir les [décisions à examiner](decisions-securite-phase-3-3.md) et le [dossier pour revue indépendante](revue-cryptographique-phase-3-3.md).

## 1. État de départ constaté

### Inventaire hébergé en lecture seule

Le connecteur Supabase identifie **app-mdpClave** comme nom de projet, en `eu-west-1`, avec le même identifiant technique que l’hôte Auth fixé dans [transport.rs](../src-tauri/src/cloud/transport.rs). PostgreSQL `17.12.0.010`. L’inventaire a porté sur les métadonnées des tables, migrations, fonctions Edge et le catalogue PostgreSQL. Aucun compte, secret, journal de production ou contenu de coffre consulté. Aucune opération de test sur ce projet.

| Élément | Observation |
| --- | --- |
| Historique | Une seule version, [20261220193234_clave_cloud_vaults](../supabase/migrations/20261220193234_clave_cloud_vaults.sql). Le catalogue correspond aux objets déclarés. Le fichier existant est inchangé. |
| Données | `public.clave_vaults`, trois champs obligatoires. `owner_id uuid`, clé primaire et référence à `auth.users(id)` avec suppression en cascade. `revision bigint > 0` et `ciphertext bytea` non vide. Au plus un coffre par compte, sans identifiant indépendant. L’inventaire indique zéro ligne, sans recomptage des données. |
| Accès | RLS activée et forcée. Propriétaire SQL `postgres`. Seul droit applicatif explicite, `SELECT` pour `authenticated`. `clave_read_own_vault` impose le propriétaire égal à `auth.uid()` et la déclaration `is_anonymous = false`. Aucun contrôle d’appareil ni d’époque. Ni lecture directe affectée à `service_role` ni écriture cliente. |
| Fonctions et événements | Schéma `clave_internal` réservé. `notify_vault_change()` en droits de l’appelant et chemin vide, déclenchée après insertion ou modification. Envoi privé `vault_changed` avec objet vide sur `clave:<owner_id>`. Aucune publication de la table observée. La politique de lecture `clave_receive_own_changes` vérifie extension Broadcast, sujet, compte et caractère non anonyme. |
| Éléments absents | Aucune Edge Function recensée. Aucun registre, journal de décisions, stockage d’enveloppes ou fonction transactionnelle d’appareil dans les schémas examinés. La configuration des jetons, la disponibilité réelle des canaux et les réglages SMTP ne se déduisent pas du catalogue. |

Le dépôt contient le répertoire des migrations, un modèle d’e-mail de récupération et les exclusions locales de la CLI. Aucun `supabase/config.toml` versionné observé. Aucune commande de liaison, publication, récupération de schéma distant ou application de migration. La CLI a uniquement fourni sa version, son aide et deux fichiers vides via `migration new`, commande locale. Aucun deuxième projet.

### Code vérifié

- [Compte et session](../src-tauri/src/cloud/mod.rs), [transport](../src-tauri/src/cloud/transport.rs), [MFA](../src-tauri/src/cloud/mfa.rs) et [persistance](../src-tauri/src/cloud/storage.rs). Accès Auth HTTPS limité aux routes prévues et à une clé publiable. Traitement sérialisé par un travailleur Rust, inscription, confirmation par OTP, connexion, gestion du TOTP, renouvellement, contrôle du compte et du niveau requis, déconnexion et persistance facultative du jeton de renouvellement dans le trousseau. La lecture locale des déclarations JWT est un contrôle de cohérence. Les « appareils » de `mfa/devices.rs` désignent des facteurs du compte.
- [Identité](../src-tauri/src/cloud/devices/identity.rs) et [intégration](../src-tauri/src/lib.rs). Après confirmation d’ouverture et contrôle de session locale, le bureau prépare le marqueur public signé et les clés natives. L’absence de trousseau avec marqueur existant n’autorise pas de remplacement silencieux. Le [registre local](../src-tauri/src/cloud/devices/registry.rs) utilise un fichier verrouillé et une publication atomique dans les simulations. Aucun client distant ni commande IPC pour ce protocole.
- [Migration v6](../src-tauri/src/store/rotation/migration.rs), [état causal](../src-tauri/src/store/causal.rs), [fusion](../src-tauri/src/store/causal/merge.rs) et [rotation locale](../src-tauri/src/store/rotation.rs). Le chemin historique v4 de `store.rs` coexiste avec le conteneur version 6. Les horloges par auteur, rangs et suppressions sont internes au document chiffré. `merge_snapshot` exige deux versions 6 de même génération locale, ouvrables avec la clé courante, et valide la fusion sous verrou. Une identité causale ne vaut pas preuve de possession. Révision du chiffré, tête du registre, génération locale et époque de synchronisation ont quatre rôles distincts.
- Les rapports [3.1](phase-3-1-migration-coffre-v6.md) et [3.2](phase-3-2-identite-et-autorisation-appareils.md) complètent ces observations. Leur transport futur, les canaux par appareil, la reprise après perte totale et l’intégration physique interpostes restent à concevoir ou à valider.

## 2. Chemin de confiance proposé

| Couche | Responsabilité | Limite |
| --- | --- | --- |
| React | Présenter les intentions, les décisions explicites, les erreurs et la comparaison | Aucun accès aux privées, jetons de service ni paramètre de validation. Une confirmation d’interface seule n’accorde aucun droit. |
| Rust du bureau | Confirmer l’ouverture locale et la session, conserver les clés, épingler la tête, vérifier l’historique et le lot, signer, encapsuler, ouvrir pour soi | Isoler la signature des commandes génériques. Recontrôler l’état après attente et ne pas conserver le verrou du coffre pendant un appel réseau. |
| Supabase Auth | Authentifier le compte et ses facteurs | L’OTP, le TOTP et la réinitialisation du compte ne délivrent aucune clé du coffre. |
| Passerelle de confiance prévue | Valider session, preuve fraîche de l’appareil, portée, signatures, rôle et lot avant appel SQL. Vérifier également chaque lecture. | Une Edge Function avec vérificateur de confiance ou un service Rust isolé reste à construire. Aucun endpoint déployé. |
| PostgreSQL | Sérialiser, vérifier de nouveau portée, parent, dates, rôle actif, époque et destinataires, consigner le résultat | Aucune primitive SQL de vérification P-256 supposée. Un appelant détenteur de la capacité réservée au vérificateur fait partie de la frontière de confiance. |
| RLS et privilèges | Refuser les rôles clients et isoler les comptes jusque dans les fonctions | Un rôle propriétaire ou doté de `BYPASSRLS` exige un traitement spécifique. Les fonctions proposées appartiennent à un rôle limité. |

### Vérification d’une requête avant validation

1. Vérifier le [JWT Supabase](https://supabase.com/docs/guides/auth/jwts) avec la bibliothèque adaptée au mode du projet ou interroger Auth. Valider signature, émetteur fixé, audience, expiration, sujet, session active, non-anonymat, niveau d’assurance et réauthentification selon l’acte. Refuser les sessions de récupération incomplètes. Le service dérive le compte de l’identité authentifiée et fixe le projet. Ne pas prendre de rôle dans les métadonnées modifiables du profil.
2. Exiger une preuve de transport fraîche, distincte de la signature historique. Proposition à examiner pour les lectures comme pour les écritures, lier dans la preuve le domaine, la version, la session, le périmètre, l’appareil, la méthode, la route, le corps exact, la tête, un défi serveur et l’expiration. Consommer le défi à usage unique avec la décision, limiter les essais et rejeter tout changement de contexte. Cette preuve et son stockage ne sont pas livrés. Une signature historique capturée ne doit pas servir de jeton de lecture.
3. Charger l’identité depuis la chaîne validée du périmètre. Pour Request, vérifier l’auto-signature avec les publiques proposées puis leur unicité. Une demande n’ouvre aucun droit. Pour les autres actes, utiliser la publique enregistrée du signataire et le rôle du parent. Vérifier les octets typés de v1 avec le vérificateur Rust de référence. Une passerelle Edge peut déléguer à ce service. En Web Crypto, importer le point brut P-256 non compressé et vérifier ECDSA avec SHA-256 et la signature fixe de 64 octets. Employer une bibliothèque compatible pour la validation de la clé ML-KEM. Voir les [formats et preuves](revue-cryptographique-phase-3-3.md).
4. Pour Grant, vérifier le défi signé par l’administrateur, son lien au candidat et à la tête, l’empreinte, la réponse signée du candidat, la décision de l’administrateur, le rôle engagé par la demande et le lot ordonné. La comparaison indépendante et la vérification du secret de défi sont locales. Recalculer l’engagement du lot et la tête dans le vérificateur. Transmettre uniquement les champs dérivés du paquet validé. Refuser les ambiguïtés de sérialisation en amont de `jsonb`.
5. Le service utilise une connexion dédiée restreinte. Dans une transaction courte, installer uniquement les déclarations vérifiées par `set_config(..., true)`, éviter tout héritage de contexte entre requêtes, prendre le rôle `clave_verifier` puis appeler la fonction paramétrée. Le rôle n’est accordé à aucun login ici. Ne jamais le donner à PostgREST ou au client. Les variables de session PostgreSQL ne constituent pas une preuve par elles-mêmes. Une connexion autorisée à les définir engage la responsabilité de la passerelle. Aucun usage de `service_role` nécessaire.
6. Renvoyer le numéro et l’empreinte calculée uniquement après validation durable. Le client reconstruit et contrôle la chaîne depuis son témoin local. Ne jamais acquitter un lot incomplet ni publier des données sur un statut incertain. Journaliser uniquement des catégories d’erreur et identifiants de corrélation non sensibles. Interdire corps, paramètres SQL, jetons et traces de secrets.

## 3. Modèle relationnel préparé

[20261226144307_clave_device_registry.sql (version déployée)](../supabase/migrations/20261226184431_clave_device_registry.sql) conserve la structure de `public.clave_vaults`. Les cinq tables sont dans `clave_internal`. Chaque relation enfant porte le couple propriétaire et coffre. Une suppression de compte se propage en cascade, comme pour le coffre existant. Avant toute ouverture réelle, traiter les conditions de suppression de compte et les délais de sauvegarde. Révoquer un appareil ne supprime pas le compte.

| Table | Objet et invariants |
| --- | --- |
| `device_heads` | Une ligne par propriétaire, référence Auth directe. Identifiant de coffre unique, projet logique, version, position et empreinte de tête, époque et position du dernier lot. Racine indépendante d’une première écriture de coffre. Aucun chiffré fictif requis. |
| `devices` | Identifiant 128 bits, publiques P-256 et ML-KEM, unicité par périmètre, empreinte SHA-256 des deux publiques de tailles fixes, nom choisi de 80 octets au plus, plateforme et dates. Première époque autorisée, rôle effectif, révocation durable. L’empreinte technique n’est pas le code de comparaison. `last_seen` indique un acte enregistré, jamais une présence en ligne. |
| `device_requests` | Nonce de 32 octets comme identifiant unique dans le périmètre, candidat et rôle demandé. Référence à la demande signée et à l’entrée de décision qui identifie le décideur et sa preuve. Une seule demande ouverte par candidat. Les nonces restent réservés après traitement. |
| `device_entries` | Journal ordonné, vérifiable et non modifiable par le rôle d’écriture après insertion. Position, tête résultante unique, signataire, nature, époque, heure signée et heure reçue. `Entry` public typé, reçu de possession pour Grant et engagement du lot. Sert aussi de source durable des futurs signaux. |
| `device_envelopes` | Une enveloppe courante par destinataire. Encapsulation de 1 088 octets, nonce de 12, chiffré authentifié de 48. La référence à l’entrée de distribution fixe époque et émetteur. Le périmètre fixe la version. Les anciennes positions et empreintes restent identifiables dans le journal. |

**États dérivés.** Une demande ouverte, non expirée et sans décision donne l’état en attente. L’heure de création signée est bornée par le serveur. Dès la limite des 300 secondes, la demande devient logiquement inutilisable même si sa ligne reste ouverte. Refus ou expiration ne donnent aucun rôle. Un nouvel essai demande un nonce neuf et les mêmes clés pour le même identifiant. Un appareil actif porte un rôle et une date d’autorisation, sans date de révocation. Son époque actuelle provient de la tête et du lot complet. Une révocation annule le rôle et conserve la date et les clés, ce qui empêche leur recyclage. L’historique conserve le rôle antérieur.

**Compatibilité.** Le compte reste propriétaire d’un seul coffre. Le registre peut exister avant le futur instantané. Le lien avec `clave_vaults` passe aujourd’hui par l’unicité du propriétaire commun. Chaque future publication devra verrouiller cette tête, contrôler le couple propriétaire et coffre et lier l’instantané à l’époque. La prise en charge de plusieurs coffres par compte imposerait de revoir les deux clés primaires et le protocole. Les essais incluent deux coffres distincts et une substitution d’identifiant pour le même compte.

## 4. Accès, transactions et événements

### Politiques et fonctions

La première migration retire `SELECT` à `authenticated` sur le coffre et rend fausses les deux anciennes politiques de lecture. Même un rétablissement accidentel du privilège ne rouvre pas ces politiques. Le déclencheur initial reste installé. Sa réception côté compte serait fermée. Il faudra inventorier les consommateurs avant toute modification hébergée. La documentation distingue [privilèges de l’API](https://supabase.com/docs/guides/api/securing-your-api), [RLS PostgreSQL](https://www.postgresql.org/docs/17/ddl-rowsecurity.html) et [politiques autorisées sur Realtime](https://supabase.com/changelog/realtime-schema-locked-down-against-modification).

Les nouvelles tables ont la RLS activée et forcée. Aucune politique pour les rôles publics, aucun accès direct pour `anon`, `authenticated`, `service_role` ou `clave_verifier`. La seule politique, pour `clave_registry_writer`, contrôle le propriétaire et le non-anonymat en lecture et en écriture. Les droits SQL réduisent encore les opérations possibles, notamment aucune insertion de tête, aucune réécriture du journal et aucune modification des publiques. Les jointures conservent les deux identifiants. Aucune vue privilégiée exposée.

[20261226144308_clave_device_transactions.sql (archive refusée)](../supabase/archives/20261226144308_clave_device_transactions.sql) réserve trois fonctions `SECURITY DEFINER` au vérificateur. Leur propriétaire est le rôle technique `clave_registry_writer`, sans connexion ni contournement RLS. Le chemin de recherche est vide, les objets qualifiés et les privilèges publics retirés. L’accès temporaire de création est repris en fin de migration. Les deux fonctions de contrôle des champs et octets restent en droits de l’appelant et privées. Voir les [précautions PostgreSQL](https://www.postgresql.org/docs/17/sql-createfunction.html).

| Fonction | Portée et résultat |
| --- | --- |
| `registry_history` | Journal du compte authentifié filtré par projet et coffre, sans enveloppes. Réservé au service qui doit sélectionner ce qu’un candidat ayant prouvé sa possession peut consulter. Ne pas livrer l’historique à un compte seul. |
| `registry_batch` | Verrou partagé, tête attendue exacte et appareil encore actif. Retourne le lot chiffré courant dans l’ordre des identifiants. La signature v1 engage le lot entier. Chaque appareil ne peut ouvrir que sa propre enveloppe. Une livraison unitaire nécessitera une autre preuve d’inclusion. |
| `registry_append` | Verrou exclusif sur la ligne de tête, contrôle de l’acteur vérifié, du parent, des dates, de l’époque et de la forme typée. Insère une décision et ses projections dans la même transaction. Aucun paramètre de promotion libre. |

**Précaution importante.** La passerelle doit vérifier la preuve avant de fournir `p_actor`, `p_next`, `p_entry` ou `p_batch`. La base vérifie les relations et les tailles. Elle ne vérifie ni la justesse mathématique d’une signature de bonne longueur ni la correspondance cryptographique de l’empreinte au lot. Le banc teste séparément ces deux niveaux. Le rôle réservé au service ne doit jamais pouvoir être sélectionné par un JWT client.

### Transitions

| Acte | Conditions et effet atomique |
| --- | --- |
| `Create` | Local en phase 3.2. Racine injectée exclusivement par la fixture SQL. Aucun chemin d’amorçage accessible au vérificateur tant que la confiance initiale reste ouverte. |
| `Request` | Publiques propres au candidat, demande fraîche auto-signée, rôle souhaité, nonce neuf. Enregistre l’identité et la demande sans rôle effectif. |
| `Refuse` | Administrateur actif et demande ouverte non expirée. Consigne la décision. Une nouvelle demande exige une autre signature et un nonce neuf. |
| `Grant` | Administrateur actif, demande encore valable, vérification du reçu et de la comparaison. Attribution exclusive du rôle demandé et approuvé. Remplace le lot pour tous les actifs à époque constante. |
| `Rename` | L’acteur actif peut uniquement modifier son propre nom. La signature et les droits restent liés aux publiques. |
| `Revoke` | Un administrateur retire un autre appareil actif, même fondateur. Retrait durable, invalidation des demandes ouvertes, époque exactement augmentée de un, lot neuf pour tous les actifs restants, puis avancement de la tête. |

La rotation et la publication du lot n’ont pas d’appel indépendant. Le protocole local les lie à l’admission ou au retrait. Aucun transfert implicite, changement de rôle en place ni rotation autonome. Ces actes exigeraient de nouvelles variantes signées. Une transaction qui échoue sur le dernier destinataire restaure l’état initial. Les contrôles d’expiration sont refaits après attente du [verrou de ligne](https://www.postgresql.org/docs/17/explicit-locking.html). En cas de conflit, relire la chaîne et demander une nouvelle décision sur le bon parent. Une répétition échoue sans second effet. Pour un accusé perdu, rechercher l’empreinte exacte dans le journal vérifié, puis contrôler la tête et les droits actuels. Aucun renvoi aveugle.

**Limites.** La rotation du secret d’appareil ne renouvelle aucune donnée de coffre dans cette phase. Le lot complet ne prouve pas qu’un émetteur malveillant a distribué la même valeur à chacun ni qu’elle est nouvelle. Un appareil déjà destinataire conserve les anciennes copies. Avant toute future synchronisation, coupler le changement de génération, les autorisations et la publication de données rechiffrées, ou bloquer la publication pendant la transition. Prévoir une reprise conservatrice après transmission d’un lot dont l’activation est incertaine.

### Realtime

Le journal d’appareils servira de curseur de reprise après validation durable. Aucun nouveau canal, publication ou déclencheur Realtime. Une future diffusion pourra regrouper Request, décision, changement de nom, révocation, nouvelle génération et disponibilité d’un lot sous un signal privé vide `registry_changed`. Un simple indicateur de changement évite de publier les rôles et les identités. Conserver séparément le futur signal de révision du contenu `vault_changed`.

Prévoir des sujets opaques, une autorisation par appareil avec durée courte, une réévaluation après renouvellement et la rotation du sujet lors d’un retrait. Les [autorisations Realtime peuvent être mises en cache](https://supabase.com/docs/guides/realtime/authorization). Les canaux déjà ouverts ne doivent pas recevoir de nouvelles informations sensibles. Un candidat obtient au plus un signal propre à sa demande. À la reconnexion, en cas de doublon ou de désordre, relire l’état par la passerelle, vérifier la tête et les droits puis réconcilier le curseur. Aucun événement ne vaut acceptation. Ne pas publier les lignes de données via Postgres Changes.

## 5. Contrats et fichiers locaux

- Les deux migrations ci-dessus ajoutent uniquement des propositions locales. Aucune modification du fichier de phase 1.
- [devices.rs](../src-tauri/src/cloud/devices.rs) déclare le module privé [remote.rs](../src-tauri/src/cloud/devices/remote.rs). `RemoteRegistry` distingue historique, lecture d’un lot à tête donnée et soumission d’une proposition. `Proposal::verify` réutilise le moteur de transitions v1 et valide notamment le défi signé joint à Grant. `Verified` est interne et non désérialisable. Aucune implémentation de réseau.
- [registry.rs](../src-tauri/src/cloud/devices/registry.rs) sépare `verify_history` de la vérification du lot complet. Les appelants existants de `verify` conservent le contrôle intégral. Le futur parcours du candidat devra utiliser le chemin sans lot. Le `Client` local de simulation reste inchangé.
- [tests.rs](../src-tauri/src/cloud/devices/tests.rs) et [remote_registry.rs](../src-tauri/src/cloud/devices/tests/remote_registry.rs) exercent des identités et des trousseaux synthétiques. [deviceIdentity.test.js](../tests/unit/deviceIdentity.test.js) couvre aussi l’absence de réseau et de journalisation dans le nouveau module.
- [hosted.sql](../tests/sql/hosted.sql) extrait les substituts partagés du [banc initial](../tests/sql/verify.mjs). [localDatabase.mjs](../tests/sql/localDatabase.mjs), [publicVector.mjs](../tests/sql/publicVector.mjs) et [registry.mjs](../tests/sql/registry.mjs) forment le nouveau banc. L’ancien reste exécuté séparément sur la seule version initiale.
- Ce rapport, le [dossier de décisions](decisions-securite-phase-3-3.md) et la [fiche de revue](revue-cryptographique-phase-3-3.md) complètent les sources. Aucune modification de React, du coffre v6, du PDF, du secours, des manifestes, du lanceur `pnpm tauri dev` ou des dépendances applicatives pour cette phase.

## 6. Essais effectués sous Windows

| Vérification | Résultat et portée |
| --- | --- |
| `pnpm check --offline --locked --quiet -- --test-threads=6` | **305 réussis, 0 échec, 6 ignorés**. Copie temporaire contrôlée par empreintes de 81 fichiers de compilation, configuration Cloud désactivée. Avertissements de code inutilisé dans le magasin. Aucun test natif ignoré forcé. |
| `pnpm test:unit` | **118 réussis**. Séparation IPC, logique locale et contrôles statiques inclus. |
| `pnpm web:build` | Réussi en répertoire temporaire, avertissement de taille sur deux fragments supérieurs à 500 Ko. |
| `pnpm test:e2e` | **170 réussis** sur Chromium en 4,7 minutes avec quatre processus, pont Tauri simulé, résolution externe bloquée et aperçu Vite local. Première exécution bloquée à la fermeture, reprise intégrale avec serveur géré séparément. |
| Contrôles supplémentaires | 9 réussites avec `python -B tests/test_tauri_static_app.py`. `rustfmt --edition 2021 --check src-tauri/src/cloud/devices.rs` réussi. |
| PGlite 0.6.3, moteur annoncé 19.0 | Banc initial et nouveau banc réussis en mémoire. Rôles, Auth et Realtime simulés. Le test de conflit est séquentiel sur ce moteur. |
| PostgreSQL natif 17.12 | Les trois migrations chargées dans une instance locale jetable. Même banc de registre réussi. Deux sessions, blocage confirmé via `pg_blocking_pids`, une révocation validée puis la tentative opposée refusée, génération unique et lot cohérent. |
| Interopérabilité | Les quatre entrées Create, Request, Grant et Revoke produites par Rust sont relues par Web Crypto sous Node. Vérification des signatures ECDSA, du reçu candidat, du parent et des engagements de lots avant leur passage en base. |

### Lecture des résultats de sécurité

Les deux comptes et les deux coffres sont synthétiques. La racine du premier provient de Rust. Le second réutilise des données publiques comme sentinelle d’isolation SQL et ne représente pas une seconde chaîne cryptographique validée. Les variations structurelles du banc SQL entrent au niveau du rôle de confiance pour contrôler les préconditions relationnelles indépendamment du vérificateur. L’une des deux révocations concurrentes est construite ainsi. La simulation d’expiration décale les dates de la demande dans une transaction annulée.

- Vérifiés en Rust et sur les vecteurs publics selon le cas, substitution de portée, signataire, clé de réception, rôle, signature, défi, réponse, chiffré et lot. La suppression du lot préserve la vérification publique et interdit la vérification complète. Le test historique recherche aussi des fragments privés et du secret d’époque en clair et sous plusieurs encodages dans les fichiers publics synthétiques.
- Vérifiés en SQL, impossibilité de lire les tables et de modifier les rôles directement, jointures et contrôles RLS après octroi accidentel simulé puis annulé, déclarations anonymes ou incomplètes, croisements de comptes et de coffres, expiration, refus, réemploi du nonce, remplacement d’une publique, autorisation indue par un membre et auto-révocation.
- Vérifiés en SQL, lot tronqué ou dupliqué, reprise après annulation, répétition, tête ancienne, révocation, refus de réinscription du révoqué, préservation de l’enveloppe restante, renommage autorisé et cascade limitée au compte supprimé. Aucun signal d’appareil ajouté aux deux signaux synthétiques du déclencheur initial.
- Le banc refuse les champs supplémentaires de contenu clair, de secret et de validation déclarée. Il contrôle l’absence du témoin injecté dans les lignes et événements et la correspondance entre le journal enregistré et les objets publics. Ces contrôles ne prouvent pas qu’un client malveillant ne peut jamais placer du clair dans un nom libre ou des octets arbitraires. Restreindre les métadonnées et interdire la collecte de noms de machine par défaut.
- Aucune validation hébergée des nouvelles règles, ni simulation fidèle du pool de connexions, du cycle JWT, des erreurs réseau, d’une coupure de courant ou du service WebSocket. Aucune preuve de non-clonabilité ni qualification physique macOS ou Linux.

### Rejouer uniquement les essais locaux du registre

Sous Windows x64, utiliser une copie de compilation de confiance contenant les sources, ressources, manifestes et tests, sans configuration Cloud ni données personnelles. Le dépôt de travail a été laissé intact pour les sorties de compilation. La préparation des paquets peut nécessiter le registre public pnpm. Le test lui-même fonctionne hors ligne avec la boucle locale. Exécuter depuis la racine de la copie.

```powershell
$ErrorActionPreference = 'Stop'
$d = (New-Item -ItemType Directory -Path (Join-Path ([IO.Path]::GetTempPath()) ([Guid]::NewGuid().ToString('N')))).FullName
$registre = (Resolve-Path tests/sql/registry.mjs).Path
$initial = (Resolve-Path tests/sql/verify.mjs).Path
pnpm --dir $d add --ignore-scripts @electric-sql/pglite@0.6.3 pg@8.16.3 @embedded-postgres/windows-x64@17.12.0-beta.19
if ($LASTEXITCODE) { throw 'Dépendances du banc indisponibles' }
$env:CARGO_TARGET_DIR = Join-Path $d 'compilation'
$env:CLAVE_TEST_PUBLIC_VECTOR = Join-Path $d 'public-vector.json'
try {
  pnpm check --offline --locked --lib cloud::devices::tests::remote_registry::verify_public_transitions_and_reject_substitutions -- --exact
  if ($LASTEXITCODE -or !(Test-Path -LiteralPath $env:CLAVE_TEST_PUBLIC_VECTOR)) { throw 'Vecteur manquant' }
  Push-Location -LiteralPath $d
  try {
    node $registre $env:CLAVE_TEST_PUBLIC_VECTOR
    if ($LASTEXITCODE) { throw 'Échec en mémoire' }
    node $registre $env:CLAVE_TEST_PUBLIC_VECTOR --postgres
    if ($LASTEXITCODE) { throw 'Échec PostgreSQL' }
    node $initial
    if ($LASTEXITCODE) { throw 'Échec du banc initial' }
  } finally { Pop-Location }
} finally {
  $env:CLAVE_TEST_PUBLIC_VECTOR = $null
  $env:CARGO_TARGET_DIR = $null
}
```

Le test Rust génère uniquement des objets publics et des enveloppes chiffrées à partir de trousseaux en mémoire. Le fichier doit être neuf. Les horodatages expirent, donc refaire le vecteur pour une nouvelle exécution. Le mode `--postgres` crée un cluster temporaire distinct avec mot de passe aléatoire transmis par canal nommé, authentification SCRAM, port local éphémère et arrêt en fin de banc. Aucun DSN fourni par l’utilisateur. Les répertoires temporaires ne sont pas supprimés par le banc. Ne jamais exécuter les fixtures sur Supabase.

## 7. Risques, retour arrière et prochaine décision

**Avant tout raccordement**, définir l’ancrage du premier appareil, la correspondance entre identifiant logique du projet et projet réel, les permissions de lecture préalables à l’admission, la preuve fraîche de transport, la politique de réauthentification et le stockage des défis. Ne pas confondre le nonce d’une demande, le défi de possession ML-KEM et la future preuve anti-rejeu de chaque requête.

Les limites v1 sont de 64 identités simultanément retenues, révocations comprises, 1 024 transitions et 8 Mio pour le fichier local. SQL borne la position et la taille des objets et du lot. Le vérificateur doit appliquer les autres limites globales avant allocation et admission. Les enregistrements refusés ou expirés restent conservés pour la traçabilité, avec plus de métadonnées que dans l’état actif local. Définir quotas, rétention, compactage avec preuve et réponse aux demandes abusives avant d’ouvrir le service. Un compte compromis pourrait épuiser le journal par des demandes signées. Le stockage de têtes divergentes ou la rétention d’une révocation par un serveur malveillant demandent une stratégie indépendante de détection.

**Retour arrière.** Prévoir une transaction par migration, dans l’ordre indiqué. Un échec avant validation permet l’annulation de la transaction. En cas d’incident après activation, retirer d’abord l’accès du service, arrêter l’émission et conserver les têtes, révocations, nonces et lots. Les droits et politiques initiaux sont documentés dans la migration historique. Les rétablir rouvrirait l’accès du compte seul. Ne le faire qu’après décision explicite et vérification de l’absence de données nécessitant les nouvelles garanties. Aucune migration inverse destructive fournie. Supprimer l’historique après utilisation détruirait les preuves nécessaires au refus des anciennes demandes.

**Autorisation distincte requise.** Examiner les [six décisions de sécurité](decisions-securite-phase-3-3.md) et demander une revue indépendante. Vérifier ensuite, dans un environnement autorisé, les capacités de création de rôles, la propriété des fonctions, les droits sur Auth et Realtime, les réglages de l’API, les consommateurs historiques et le comportement du pool. Toute application distante des migrations, attribution de rôle à une connexion, création de passerelle, activation de canal ou publication de données sort de la présente phase.

Aucun commit, push, changement de branche ou réinitialisation. Les travaux locaux préexistants sont conservés. Aucun démarrage de l’application avec le profil réel. **Les phases 3.3B et 3.4 n’ont pas commencé.**
