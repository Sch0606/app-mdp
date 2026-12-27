# Clave Cloud — Audit de préparation à la Phase 3

**Synchronisation chiffrée de bout en bout entre plusieurs appareils**

25 décembre 2026 · Clave 0.3.9 · Branche `main` · Base Git `b4253f9dd03cc54fa1eccd8546c12ad1c4cac83b`

[État des lieux](#1-résumé-de-létat-actuel) · [Chiffrement et secours](#5-analyse-cryptographique) · [Appareils](#6-analyse-de-la-gestion-multi-appareils) · [Protocole](#7-analyse-du-protocole-de-synchronisation) · [Supabase](#8-analyse-supabase-et-rls) · [Risques](#9-risques-identifiés-et-niveau-de-gravité) · [Décisions](#10-décisions-architecturales-encore-nécessaires) · [Étapes](#11-plan-dimplémentation-recommandé-étape-par-étape) · [Tests](#12-plan-de-tests-et-critères-de-validation) · [Conclusion](#13-conclusion-sur-la-préparation-de-clave-à-la-phase-3)

## 1. Résumé de l’état actuel

**Avis favorable pour préparer et tester le moteur hors ligne après accord. Avis défavorable pour synchroniser de vrais coffres ou ouvrir les écritures.** Clave sait déjà ouvrir, modifier, protéger et récupérer un coffre sans compte. Le client sait aussi maintenir une session Supabase. Il manque le lien de confiance entre un coffre donné, les installations qui y ont droit et les versions qu’elles peuvent publier.

| Question de décision | Réponse au jour de l’audit |
| --- | --- |
| Peut-on conserver le fonctionnement local et le kit actuel ? | Oui, à condition de séparer les clés et de traiter la reprise après rotation locale. Aucune modification du maître, du kit ou des formats existants n’est requise pour le premier lot de tests. |
| Le compte autorise-t-il un appareil à déchiffrer un coffre ? | Aucune clé de synchronisation n’existe. Les « appareils » de l’écran Cloud sont des facteurs TOTP. La politique de lecture actuelle reconnaît le propriétaire du compte, sans preuve d’installation. |
| Le protocole est-il assez précis ? | Les principes de fusion et de rotation sont exploitables pour des tests. La représentation des versions, les preuves d’autorisation, la reprise après panne et le traitement des partitions prolongées restent à spécifier. |
| Le serveur peut-il accepter les écritures ? | Les rôles applicatifs n’ont aucun droit d’écriture sur le coffre. Il manque une transaction unique pour vérifier les droits et publier une révision avec son reçu. |
| Que faire en premier ? | Après validation du périmètre, préciser comment identifier chaque objet et tester les modifications concurrentes sur des données fictives. Commencer par le cas reproductible d’une sélection qui change de cible après rechargement. |

### Périmètre et valeur des preuves

- **Code vérifié** désigne l’arbre de travail, modifications locales et fichiers non suivis inclus. Le seul commit de base ne contient notamment pas les modules Cloud, les nouveaux écrans et le modèle de protocole observés ici. La version est confirmée par [Cargo.toml](../src-tauri/Cargo.toml) et [package.json](../package.json). Les noms Rust abrégés sont relatifs à `src-tauri/src/` et les noms React à `src/`. Les liens pointent vers les fichiers examinés.
- **Catalogue distant vérifié** désigne la liste des migrations, les métadonnées PostgreSQL et les diagnostics du [projet app-mdpClave](https://supabase.com/dashboard/project/bpedafhgfqaqunldmoxi). Seules des lectures ont été effectuées. Aucune ligne de coffre, de compte, de session ou de message consultée. L’absence de transfert antérieur est une information fournie par le propriétaire. Le nombre de lignes n’a pas été contrôlé.
- **Exécuté** renvoie aux tests locaux de la section 12. Les essais réels d’authentification et de récupération Cloud sont tenus pour acquis dans l’environnement indiqué par le propriétaire. Ils n’ont pas été rejoués. Aucun essai physique, envoi d’e-mail, appel Auth du client ou transfert de coffre pendant cet audit.
- **Conception Phase 2** renvoie à [l’architecture](architecture-cloud-clave.md#conception-détaillée-soumise-à-approbation), au [rapport de Phase 2](phase-2-cloud-report.md) et à [l’analyse de sécurité](securite-cloud.md). **Proposition** ou **à décider** désigne un travail futur. Aucune proposition de ce rapport n’est appliquée.

## 2. Fonctionnalités déjà implémentées et vérifiées

| Fonction | Preuve dans l’arbre de travail | Portée vérifiée |
| --- | --- | --- |
| Ouverture et édition locales | [App.jsx](../src/App.jsx), `openVault`, `auth_status`, `unlock`, `charger` dans [lib.rs](../src-tauri/src/lib.rs), `PasswordStore::{prepare_open,finish_open,confirm_open,lock}` dans [store.rs](../src-tauri/src/store.rs) | Le démarrage et le ticket d’ouverture ne dépendent pas de Supabase. Le verrouillage retire la clé de session, invalide les références et l’accès de remplissage, puis avance `lock_epoch`. |
| Séparation des écrans | [LockScreen.jsx](../src/components/auth/LockScreen.jsx), [CloudAccount.jsx](../src/components/cloud/CloudAccount.jsx), [CloudVerification.jsx](../src/components/cloud/CloudVerification.jsx) | L’entrée Cloud efface le champ maître et ouvre un formulaire distinct. Le compte reçoit `motDePasseCloud`. Le secours local passe par `recuperer_coffre`. L’écran de compte annonce la synchronisation désactivée. |
| Compte, confirmation et MFA | [cloud/mod.rs](../src-tauri/src/cloud/mod.rs), `Auth::handle`, `Session::parse`, [cloud/mfa.rs](../src-tauri/src/cloud/mfa.rs), `check_code`, `with_factors`, `challenge` | Inscription, connexion, confirmation avec six chiffres conservés comme chaîne, renvoi, contrôle d’identité confirmée et non anonyme. Si le profil est protégé, défi TOTP et vérification de la continuité du sujet, de la session et du niveau `aal2`. |
| Récupération du compte | [mfa/recovery.rs](../src-tauri/src/cloud/mfa/recovery.rs), `recover`, `verify_email`, `reset` et `Auth::verify_totp` | Le client exige OTP e-mail puis TOTP déjà vérifié. Sans facteur utilisable, il interrompt le parcours. La session temporaire est isolée. Après changement du mot de passe Cloud, le client demande la déconnexion globale et distingue les résultats incertains. Ce parcours ne reçoit aucun code de secours local. |
| Sessions | `Cloud::start`, `Auth::{restore,remember,refresh_if_due,forget}`, [storage.rs](../src-tauri/src/cloud/storage.rs) | Traitement Rust sérialisé et borné. Mémorisation volontaire du renouvellement avec projet, emplacement et utilisateur. Marqueur local aléatoire, suspension avant renouvellement, relecture après écriture, contrôle d’identité et rejet d’une reprise MFA insuffisante. Le jeton d’accès reste en mémoire Rust. |
| Adaptateurs natifs | [Windows](../src-tauri/src/cloud/storage/windows.rs), [macOS](../src-tauri/src/cloud/storage/macos.rs), [Linux](../src-tauri/src/cloud/storage/linux.rs) | Credential Manager, Keychain limité à cet appareil, Secret Service avec session chiffrée et collection accessible. Implémentations inspectées. Ces trousseaux servent actuellement à Auth. Leurs comportements sur chaque machine n’ont pas été réévalués. |
| Transport et cloisonnement IPC | [transport.rs](../src-tauri/src/cloud/transport.rs), `Endpoint` et `Body`, [safe_fetch.rs](../src-tauri/src/safe_fetch.rs), `auth_client`, [pq_tls.rs](../src-tauri/src/pq_tls.rs), [permissions](../src-tauri/permissions/clave.json), [capacités principales](../src-tauri/capabilities/default.json) | Hôte Auth fixe, HTTPS, adresses publiques contrôlées, sans redirection automatique ni proxy. Les 17 commandes Cloud enregistrées dans `lib.rs` passent par `Cloud::execute` et `main_only`. Les [suggestions](../src-tauri/capabilities/desktop-autofill.json) sont séparées. La [CSP](../src-tauri/tauri.conf.json) n’ouvre pas la WebView à Supabase. |
| Vue du coffre et contrôle Windows | [vault_view.rs](../src-tauri/src/vault_view.rs), `Snapshot`, `Summary`, `Target`, `selected` et [native_validation.rs](../src-tauri/src/native_validation.rs), `windows_ipc` | `charger` retourne `categories`, `tags`, `tagColors`. Le scénario Windows lit bien `view.categories.Test[0].reference`. La vue expose des métadonnées sensibles et des indicateurs de présence, sans mot de passe, notes ou graine TOTP. Le test natif est présent, non relancé. |

**Précision sur les secrets affichés.** Les statuts IPC ne transportent pas les jetons Auth. L’enrôlement TOTP fournit volontairement un QR et, sur demande, une URI à l’interface via `Status::Association` et `Status::Uri`. Le premier kit local et des secrets consultés à la demande passent également par la WebView. Il faut donc préserver le cloisonnement des commandes, exclure les traces de corps IPC et empêcher toute remise des futures clés de synchronisation à React.

## 3. Fonctionnalités partiellement implémentées

| Élément disponible | Limite observée et conséquence |
| --- | --- |
| Identifiant `PasswordEntry.lineage` | `store.rs`, `new_lineage`, `normalize_state`, `add_passwords`, `update_password`, `restore_history` et `merge_backup`. Identifiant aléatoire de 16 octets, facultatif sur les anciennes entrées. Créé à la lecture si absent, il peut varier entre deux lectures avant sauvegarde. Certains imports et restaurations créent une nouvelle filiation. Il manque une attribution durable contrôlée et une règle d’unicité. |
| Historique, corbeille et dates | `ActivityRecord`, `TrashRecord`, `TrashedCategory`, `delete_password`, `purge_versions`, `normalize_state`. Les versions locales gardent des indices et des dates. La corbeille est filtrée après 30 jours et peut être vidée avant. Aucun accusé de réception par poste. |
| Écritures sûres d’un fichier | `write_private_file` et [rotation.rs](../src-tauri/src/store/rotation.rs), `verified_replace`, `save_restoration`. Fichier temporaire, synchronisation et remplacement. La rotation et la restauration ajoutent une relecture authentifiée avec comparaison. Aucune transaction commune avec base de fusion, clés Cloud, opération en attente et curseur. |
| Actualisation du coffre ouvert | [autofill.rs](../src-tauri/src/autofill.rs), `save_candidate`, événement local `vault-changed`, [externalVaultSync.js](../src/lib/externalVaultSync.js) et `App.jsx`. La vue est rechargée si la session locale reste actuelle. Le message attribue le changement au navigateur. Il manque le traitement des retours dans le désordre au sein d’une même session et l’identification de la source. |
| Schéma et signal privés | [Migration unique](../supabase/migrations/20261220193234_clave_cloud_vaults.sql). Table et déclencheur installés, politique par compte. Aucun contrôle par appareil ni abonnement du bureau. |
| Simulations | [cloudProtocolModel.test.js](../tests/unit/cloudProtocolModel.test.js), `reconcile` et `ledger`. Six scénarios réussis sur des symboles fictifs. Le modèle ne fait appel à aucun moteur Rust, stockage persistant ou serveur. |
| Disponibilité de la récupération Cloud selon le binaire | `transport.rs`, `Supabase::request` refuse `Recover` sans `CLAVE_CLOUD_RECOVERY_OTP=1` à la compilation. [tools/tauri.cjs](../tools/tauri.cjs) la fixe en développement. [release.yml](../.github/workflows/release.yml) fournit la clé publiable et `CLAVE_REQUIRE_CLOUD`, sans définir explicitement ce commutateur. [build.rs](../src-tauri/build.rs) contrôle la clé publiable. L’essai réel validé reste acquis. La parité du binaire distribué n’est pas établie par ces fichiers. Aucun changement proposé à ce parcours dans le lot de synchronisation. |

## 4. Fonctionnalités encore absentes

La lecture de `cloud::Action`, `cloud::mfa::Security`, `Endpoint::path`, `Body`, du registre `generate_handler!`, des écrans et du catalogue SQL n’a révélé aucun chemin de synchronisation opérationnel. L’origine est fixée à `/auth/v1` dans `src-tauri/src/cloud/transport.rs`. La recherche des références à `clave_vaults`, aux routes de données et à Realtime dans le code applicatif confirme cette séparation.

1. **Association explicite** entre projet, compte, coffre local, coffre distant et identité durable du poste. Aucun démarrage conditionnel du premier coffre ni rapprochement de deux coffres préexistants.
2. **Gestion des clés** de synchronisation, clés privées d’installation, registre signé, enveloppes, rotation, retrait et réadmission.
3. **État portable** versionné, authentification de l’auteur, décodage borné, base commune persistante, versions par objet, journal chiffré et marqueurs de suppression.
4. **Serveur de publication** avec autorisation par appareil pour la lecture et l’écriture, révisions immuables, comparaison du parent, reçus durables et gestion de la rétention.
5. **Client de synchronisation** automatique, abonnement privé, rattrapage, reprise après interruption, application atomique et invalidation des réponses périmées.
6. **Parcours utilisateur** d’association, révocation, conflit, équipement perdu, déconnexion avec modifications en attente, état de progression et erreurs récupérables. Aucun essai bout en bout de ce moteur ne peut encore être effectué.

## 5. Analyse cryptographique

### 5.1. Protection locale vérifiée

Le [manifeste Rust](../src-tauri/Cargo.toml) et son [verrou de dépendances](../src-tauri/Cargo.lock) résolvent `aes-gcm` 0.10.3 et `argon2` 0.6.0. Les paramètres ci-dessous proviennent des fonctions actives de `src-tauri/src/store.rs` et `store/rotation.rs`.

| Étape | Fonctionnement constaté |
| --- | --- |
| Clé des données locales, ou DEK | `SecretKey` est un tableau de 32 octets sous `Zeroizing`. `setup_master_password` réutilise la clé héritée si nécessaire ou appelle `generate_key` avec `OsRng`. Le maître ne sert pas directement de clé du document. |
| Protection de la DEK | `argon_key` utilise Argon2id v19, 65 536 Kio, 3 passes, parallélisme 4, sortie de 32 octets. `build_auth_file` et `build_key_slot` tirent des sels indépendants de 16 octets. `slot_aad` lie version, rôle maître ou secours, paramètres et sel à l’enveloppe v3. `derive_key` conserve un chemin PBKDF2 borné pour les données héritées. |
| Chiffrement | `encrypt_payload_with_aad` et `decrypt_payload_with_aad` utilisent AES-256-GCM. Nonce aléatoire de 12 octets, texte chiffré et étiquette de 16 octets, encodés en Base64 pour le stockage. Les données associées authentifient le contexte. Elles ne sont pas confidentielles. |
| Coffre v4 | `seal_v4` et `open_sealed_vault` protègent le `VaultState` complet, dont catégories, étiquettes, couleurs, historique et corbeille. Les données associées couvrent format, version et algorithme. L’authentification locale v3 est séparée. |
| Coffre v5 | `Header`, `Bundle::seal` et `Bundle::open` authentifient la sérialisation de l’en-tête entier, avec génération, authentification, biométrie éventuelle et identifiant de kit éventuel. Le retirer ou le réécrire invaliderait l’authentification du document. `save_bundle` vérifie aussi le document courant. |
| Rotation | `prepare_rotation` génère une DEK et une génération neuves. `publish` relit le dernier état, contrôle `lock_epoch` et appelle `verified_replace`. Le témoin local de génération est écrit après remplacement durable. Il n’ordonne pas les modifications d’entrées. |

**Conséquence.** Un fichier v4 isolé est incomplet. Envoyer un paquet v5 diffuserait des enveloppes locales et couplerait des appareils aux choix de protection d’un autre poste. `export_backup` sérialise une projection protégée par son propre mot de passe, selon les versions d’export 4 à 6. `merge_backup` rapproche des contenus et réattribue des filiations, sans suppression causale. Enfin, la projection IPC est incomplète. Aucun de ces quatre objets ne convient comme unité de réplication.

### 5.2. Un seul code de secours de 160 bits

**Invariance impérative.** `RECOVERY_KEY_BYTES = 20`. `generate_recovery_key` effectue un seul tirage, encode 32 caractères Base32 sans remplissage et forme huit groupes de quatre. [emergencyKit.js](../src/lib/emergencyKit.js), `formatRecoveryKeyLines` et `buildEmergencyKitPdf`, distribue ces groupes sur deux lignes de quatre pour le premier PDF. Il faut réunir les deux parties. `recovery_dek` exige 32 caractères après normalisation et ouvre une seule enveloppe. Le parcours de remplacement [rotation/kit.rs](../src-tauri/src/store/rotation/kit.rs) écrit le code entier sur une ligne, avec un numéro de kit distinct, relit le PDF et vérifie l’activation. Ce numéro identifie le kit et ne permet pas de récupérer le coffre.

`recover_with_key` requiert les données chiffrées intactes et l’enveloppe correspondante, séparée en v4 ou incluse en v5. La récupération ouvre l’ancienne DEK, prépare une nouvelle génération avec le **même code actif**, sans l’ancienne biométrie, puis vérifie le remplacement. L’entrée IPC `recuperer_coffre` prépare l’ouverture locale. Voir le test Rust [one_complete_kit_recovers_on_a_clean_profile_with_matching_data_only](../src-tauri/src/store/rotation/tests.rs), qui refuse chaque moitié seule, et les [tests de présentation](../tests/unit/tags-and-kit.test.js).

**Compatibilité conditionnelle.** Un futur état Cloud local doit pouvoir être reprotégé lors d’une rotation ou être déclaré indisponible sans bloquer la récupération locale. Une copie restaurée ailleurs exige une nouvelle identité et l’accord d’un administrateur restant. Ni le PDF, ni son identifiant, ni le code, ni une valeur dérivée de celui-ci ne doivent être transmis à Supabase ou servir de preuve Auth. La variante de reprise distante envisagée dans `architecture-cloud-clave.md`, « Secours d’un poste de remplacement », est écartée du périmètre actuel. Après perte de tous les postes autorisés, aucune restauration de la copie Cloud ne peut être promise. Une sauvegarde indépendante conserve son propre mode d’ouverture.

### 5.3. Clés de synchronisation envisagées en Phase 2

**Proposition à examiner, sans sélection de nouvelle suite cryptographique.** L’[architecture de Phase 2](architecture-cloud-clave.md#hiérarchie-et-garde) sépare les fonctions suivantes.

- **Identité d’installation.** Générer localement un identifiant aléatoire et des clés indépendantes pour la signature et la réception. Protéger les privées derrière l’ouverture locale. Diffuser uniquement les clés publiques et les attestations nécessaires. Une clé de signature attribue une publication à un auteur, ce qu’un secret symétrique commun ne suffit pas à faire.
- **Autorité du registre.** Épingler une racine vérifiée indépendamment au premier appairage. Lier chaque transition signée au registre précédent, à son numéro et à son empreinte. Séparer publication et administration, spécifier la succession et le refus des états divergents.
- **Secret de synchronisation d’époque.** Sur un administrateur déverrouillé, tirer localement 32 octets aléatoires indépendants par coffre et par rotation avec un générateur cryptographique du système. En cas d’échec, interrompre l’opération Cloud. Une époque désigne la période où les mêmes destinataires partagent ce secret. Aucune dérivation depuis le maître, la DEK, le kit, un mot de passe Cloud ou un jeton.
- **Clé de contenu.** La Phase 2 propose une clé fraîche pour chaque opération scellant un instantané en AES-256-GCM. Protéger séparément cette clé sous le secret d’époque. Seules des enveloppes chiffrées pour les destinataires autorisés sont stockables sur le serveur. Le secret d’époque et les clés de contenu en clair restent dans Rust sur les postes habilités.

| Option à comparer | Avantage | Limite et condition de sécurité |
| --- | --- | --- |
| Secret d’époque et clé de contenu par publication, proposition de Phase 2 | Une enveloppe du secret par poste et par époque, puis un coût limité par écriture. Les rotations locales restent indépendantes. | La compromission d’un secret d’époque expose les contenus de cette époque accessibles avec leurs enveloppes. Il faut formaliser la séparation des usages, les signatures et le renouvellement complet. |
| Distribuer directement chaque clé de contenu aux postes actifs | Destinataires explicités par version, sans secret symétrique stable partagé entre publications. | Coût proportionnel au nombre de postes pour chaque écriture. Réaccès à l’historique, disponibilité des destinataires publics et arrivée d’un nouveau poste à spécifier. Le registre signé et le contrôle de fraîcheur restent indispensables. |
| Enveloppe asynchrone par destinataire, par exemple [HPKE](https://www.rfc-editor.org/rfc/rfc9180.html#section-9.7) | Un poste légitime hors ligne peut retirer plus tard sa nouvelle enveloppe. | Le mode de base ne prouve pas l’identité de l’émetteur. Vérifier indépendamment les clés, signer le contexte et traiter expiration, substitution et rejeu. |
| Transfert direct lors d’un appairage vérifié entre deux postes | Réduit le besoin de conserver des enveloppes d’association côté serveur. | Nécessite deux postes disponibles et un canal authentifié. Sans mécanisme complémentaire, un survivant hors ligne manque une rotation. L’historique et la perte d’appareil restent à traiter. |

La protection de la clé de contenu par une dérivation distincte, par exemple [HKDF](https://www.rfc-editor.org/rfc/rfc5869.html#section-3.2), figure parmi les candidats documentés. Aucune primitive, bibliothèque de signature, dérivation additionnelle ou convention de sérialisation n’est adoptée ici. Préserver intégralement AES-256-GCM, Argon2id et les dérivations locales existantes. Revoir séparément les nouvelles constructions et leurs vecteurs d’interopérabilité avant développement cryptographique.

### 5.4. Contrat de sécurité à figer

1. **Sceller avant le réseau.** Ne rendre le transport capable de recevoir que des paquets déjà chiffrés et bornés. Garder dans le chiffré identités métier, sites, mots de passe, notes, graines TOTP du coffre, noms et couleurs, historique retenu, identifiants d’objets et détails de fusion. Exclure les secrets Auth, caches, biométrie, liens de partage, kit et appairage de l’extension. Le protocole Auth, distinct, envoie nécessairement les identifiants Cloud à son service. Aucun champ maître n’alimente ses commandes. Une saisie volontaire du même texte dans deux formulaires reste possible.
2. **Lier chaque paquet à son contexte.** Définir un encodage canonique versionné et des données associées couvrant projet, compte, coffre, suite, époque, numéro et empreinte du registre, auteur, opération, révision prévue et empreinte du parent. Spécifier le parent initial. La signature doit couvrir le manifeste, les enveloppes pertinentes et le chiffré complet sans dépendance circulaire. Le serveur verra encore identifiants de routage, volumes, horaires et relations entre postes.
3. **Protéger l’unicité des nonces.** Aucun couple clé/nonce réutilisé pour deux messages, y compris pour les enveloppes, après redémarrage, copie de profil ou reprise. Conserver les octets scellés pour un renvoi identique. Un contenu ou parent différent impose une opération et un scellement neufs. Voir [NIST SP 800-38D](https://csrc.nist.gov/pubs/sp/800/38/d/final) et [RFC 5116, section 3.1](https://www.rfc-editor.org/rfc/rfc5116.html#section-3.1).
4. **Authentifier avant application.** Borner le flux avant allocation, vérifier structure, suite, registre, rôle de l’auteur à la révision concernée, signature, contexte, parent et époque. Authentifier le chiffré avant tout traitement métier. Rejeter doublons, références impossibles et versions inconnues. Isoler l’erreur, sans écrasement du dernier bon état ni repli en clair.
5. **Distinguer authenticité et fraîcheur.** Un ancien paquet valide reste authentique. Mémoriser durablement numéro **et** empreinte de tête et de registre. Bloquer les reculs, les sauts sans chaîne vérifiable et les empreintes incompatibles. Un serveur actif peut cacher une branche ou maintenir deux vues cohérentes. Un poste neuf ou restauré doit comparer son point de départ avec un poste de confiance ou un témoin indépendant. Une garantie absolue de fraîcheur est impossible sur la seule affirmation de ce serveur.

### 5.5. Garde locale des clés et reprise

| Proposition de Phase 2 | Bénéfice | Point à résoudre avant approbation |
| --- | --- | --- |
| État de synchronisation dans un futur document local versionné | Données, clés, base de fusion et progression peuvent être publiées ensemble. | Migration et refus des anciens écrivains susceptibles de perdre les champs, reprise, clonage et tests de compatibilité. Incompatible avec une modification des formats pendant cette mission. |
| Fichier compagnon chiffré, lié au coffre et au poste | Permet d’étudier la préservation des formats v4 et v5. | Deux remplacements séparés ne sont pas atomiques. Il faut un journal récupérable et une protection renouvelable lors du changement de DEK, y compris après secours, kit et biométrie. |

Un trousseau natif ou une clé matérielle peut compléter l’une de ces options, sous réserve de disponibilité sur les trois systèmes. Le marqueur de session `cloud-session-v1` ne constitue pas une identité d’appareil. Un secret système accessible alors que le coffre est fermé ne doit jamais suffire à déchiffrer. Une copie de profil ne doit pas devenir automatiquement un deuxième écrivain avec les mêmes clés. Il faut définir comment détecter un clonage ou imposer une nouvelle association lorsque la preuve locale manque. Un identifiant logiciel copiable seul ne garantit pas cette propriété.

## 6. Analyse de la gestion multi-appareils

**Constat central.** Dans `cloud/mfa.rs`, `Identity::devices` filtre les facteurs TOTP vérifiés et produit `Device { id, name }`. [mfa/devices.rs](../src-tauri/src/cloud/mfa/devices.rs) réauthentifie, enrôle, active ou retire un facteur. [CloudSecurity.jsx](../src/components/cloud/CloudSecurity.jsx) pilote ces actions. `retirer_appareil_cloud` supprime donc un facteur MFA. Il n’existe ni paire de clés d’installation, ni autorisation de lire un coffre, ni révocation de cette autorisation. La limite de dix facteurs du client ne définit aucune limite de postes E2EE.

### Cycle proposé, entièrement à développer

| Situation | Comportement attendu et point de contrôle |
| --- | --- |
| A initialise | Avec compte confirmé et coffre ouvert, obtenir un choix explicite. Créer une identité de coffre distincte du compte et une racine locale. Initialiser sous condition atomique d’absence. Une erreur de lecture ne vaut jamais absence. Deux créations concurrentes doivent avoir un seul gagnant. |
| B demande à rejoindre | Créer ses propres clés et sa protection locale. Signer une demande courte, à usage unique, liée au projet, compte, coffre, rôle, clés, suite, défis et échéance. L’attente ne confère aucun accès aux révisions ou enveloppes. |
| A autorise B | Réauthentifier l’administrateur. Comparer directement, par exemple via QR entre les appareils, l’empreinte d’un échange incluant les deux identités, la racine, la tête, le registre et l’époque. Refuser toute divergence. Faire confirmer le rôle et vérifier que A est encore habilité au moment de publier. |
| B reçoit sa clé | Vérifier chaîne, destinataire, contexte et signature avant ouverture. Confirmer la possession puis activer sous condition de version et de défi. Si une enveloppe exploitable a déjà été remise, considérer le secret comme distribué même si l’activation échoue. Geler et renouveler si nécessaire. Pour un coffre local déjà rempli, proposer un rapprochement explicite et conserver les deux originaux. |
| Poste actif | Pour chaque opération sensible, faire valider jeton, session courante, compte, coffre, état du poste, rôle et preuve de possession récente liée à la cible, au corps et à un défi non réutilisable. Couvrir lecture, historique, enveloppes, reçus, publication et obtention du droit d’abonnement. Les contrôles de cohérence de `Session::claims` côté client ne remplacent pas cette validation serveur. |
| Poste perdu ou retiré | Un autre administrateur signe le retrait. Ordonner retrait et écriture sur la même tête. Refuser les nouveaux accès du poste, invalider ses liaisons de session, retirer ses enveloppes disponibles et geler les publications. Suspendre les anciens canaux et changer de génération de sujet. Éviter la suppression accidentelle de la dernière autorité. |
| Rotation interrompue | Garder le gel côté Cloud. Un administrateur encore valide prépare un secret indépendant, des enveloppes limitées aux survivants et un instantané complet sous une clé neuve. Publier ensemble nouvelle tête, registre, époque et enveloppes sous condition de version. Reprendre sans réactiver l’ancienne époque. |
| Retour après plusieurs jours | Commencer par vérifier les droits et la continuité du registre. Un survivant récupère l’enveloppe courante, vérifie la tête et rapproche ses changements locaux. Un poste révoqué ne peut ni recevoir les nouvelles clés ni publier sa file. Un refus authentifié suspend la synchronisation. Une indisponibilité réseau laisse la file intacte. |
| Déconnexion, changement de compte, réinstallation | Annuler les tâches et abonnements du compte sortant, refuser les résultats tardifs et isoler la file par projet, compte et coffre. Conserver les données locales. Une réinstallation doit rétablir la confiance avec une identité neuve. Un changement de compte ne réaffecte jamais une file. |

**Limite de la révocation.** Elle protège l’avenir à partir d’une coupure de droits effective et d’une rotation confirmée. Un ancien poste peut conserver du clair, sa copie locale, ses captures, ses anciennes clés et les chiffrés correspondants. Aucune révocation ne garantit leur effacement. Après compromission, les secrets des services concernés peuvent devoir être remplacés. Un poste actif malveillant peut également divulguer ce qu’il est autorisé à lire.

**Limite en cas de serveur hostile.** Le contrôle serveur suppose un service d’autorisation qui applique effectivement les retraits. Si le stockage masque le retrait à certains clients, ils pourraient continuer à publier sous une ancienne époque. Le registre signé seul ne prouve pas que le dernier registre a été présenté. Définir la source de fraîcheur requise avant publication et le comportement si elle est indisponible. Dans le doute, différer le Cloud et maintenir le travail local.

## 7. Analyse du protocole de synchronisation

### 7.1. Distinguer quatre notions de version

La [Phase 2](architecture-cloud-clave.md#révisions-conflits-et-reprise-hors-ligne) décrit une progression par instantanés avec fusion locale. Elle n’implémente pas une réplication différentielle par entrée.

| Niveau | Existant | Contrat à définir |
| --- | --- | --- |
| Session et protection locales | `lock_epoch`, `view_key`, `Header.generation`, `pairing_generation` et `authorization::Stamp::check` | Invalider les travaux périmés. Une génération de clé locale ne change pas à chaque modification. Ajouter un suivi distinct des mutations durables. |
| Objet métier | `lineage` facultatif, catégories indexées par nom, étiquettes dans un ensemble de chaînes, dates à la seconde | Identité stable et unique par accès, catégorie et étiquette. Définir version, ancêtre et identité des suppressions, des liens et des résolutions. Les dates restent informatives. |
| Coffre distant | Un entier positif `revision` | Définir la révision initiale, le parent, l’empreinte du paquet, le numéro suivant, la tête authentifiée et les preuves de continuité. Traiter le `bigint` sans perte si une valeur passe par JavaScript. |
| Autorisation et chiffrement | Aucun registre ni secret partagé | Distinguer version du registre et époque de clé. Une transition de rôle et une rotation ne sont pas forcément le même événement. Vérifier leurs liens à chaque révision. |

**Deux choix cohérents à comparer.** Avec des instantanés complets, le journal local décrit les mutations et chaque publication transporte un seul état logique chiffré. La fusion reste par entrée. Le coût augmente avec la taille du coffre, même pour une petite correction. Avec des changements individuels et des instantanés périodiques, les transferts diminuent potentiellement, au prix d’un journal distant, d’une gestion des lacunes, du compactage et de métadonnées de trafic supplémentaires. La Phase 2 privilégie le premier modèle. Mesurer avant de décider.

**Dans les deux cas**, identifier la frontière exacte de chaque instantané. Une base à la révision R contient les effets validés jusqu’à R. Si des changements distants sont introduits, ne rejouer que la suite authentifiée et sans trou après R. Vérifier que la reconstruction donne le même état logique que l’instantané de référence, y compris conflits, suppressions et catalogue. Conserver séparément les changements locaux non acquittés. Une révision manquante déclenche un rattrapage ou une nouvelle base vérifiée. Aucune hypothèse de suppression à partir d’une simple absence.

### 7.2. Identités et compatibilité avec les mutations existantes

- **Attribution initiale.** Avant le premier envoi, stabiliser une seule fois les filiations absentes et contrôler les doublons entre objets actifs. Distinguer les versions historiques légitimement rattachées à la même entrée. Si deux copies anciennes ont reçu des identités différentes, demander un rapprochement. Le couple site et adresse e-mail ne suffit pas à prouver l’identité.
- **Portée du journal.** Couvrir `add_password`, `add_passwords`, `update_password`, `delete_password`, `merge_duplicates`, favoris, déplacements, restauration, purge, modifications de catégories et d’étiquettes, import et extension. `change_tag` peut réécrire plusieurs fiches sans changer leur date, `rename_category` déplace les contenus et `mark_accessed` écrit lors d’une consultation. Définir si les consultations restent locales pour éviter des conflits et une indication d’usage à chaque lecture. Une opération groupée doit rester indivisible.
- **Cibles obsolètes, cas reproduit.** Dans [vaultReducer.js](../src/state/vaultReducer.js), `select-entry` stocke catégorie et index. `load` conserve la sélection si une fiche correspond encore aux filtres à cet index. Avec `[A, B, C]` et B sélectionnée à l’index 1, `refreshVaultFromExternalChange` recharge `[B, C]`. La sélection désigne désormais **C**. Reproduit en mémoire avec les fonctions actuelles, sans suppression réelle. [App.jsx](../src/App.jsx) et `lib.rs` passent encore catégorie et index à `supprimer_acces`, `definir_favori`, `marquer_consulte` et deux positions à `fusionner_doublons`. Des actions sur historique et corbeille utilisent aussi des indices. Un brouillon ou une confirmation périmée peut alors viser un voisin.
- **Contrôle insuffisant pour la concurrence.** `modifier` contrôle déjà `vault_view::selected`. La référence HMAC lie notamment position, catégorie, date et certains champs secrets. `vault_view::reference` ne couvre ni filiation, ni étiquettes, ni favori en tant que tel, ni icône. La combinaison de `change_tag`, d’une référence encore valide et d’une édition plus ancienne renvoyant ses étiquettes mérite un test de non-régression. Avant application distante, exiger une cible et une version attendue contrôlées dans Rust, revalider les deux côtés d’une fusion, préserver les brouillons, invalider une sélection ambiguë et ignorer les réponses tardives.
- **Extension et services voisins.** [service-worker.js](../browser-extension/service-worker.js) et le [manifeste](../browser-extension/manifest.json) utilisent le pont local v2. `autofill::save_candidate` peut créer ou actualiser directement une entrée. Une capture exclusivement dans React manquerait ces écritures. Réévaluer les candidats, suggestions bureau, autorisations, copies et tickets après fusion. Ne pas étendre les permissions de l’extension ni réutiliser le flux distinct de [partage](../src-tauri/src/share.rs). Une donnée distante ne doit déclencher ni ouverture de lien ni envoi automatique de métadonnées à un service tiers.

### 7.3. Fusion, suppressions et conservation

**Règle candidate.** Partir d’un ancêtre commun authentifié et effectuer une fusion à trois versions pour chaque identifiant. Le journal conserve la version de départ, le type d’action, l’identité de l’opération et son résultat. Un ordre causal doit pouvoir être démontré, par exemple par une filiation de versions rattachée aux révisions communes. Des vecteurs de versions constitueraient une autre option, plus coûteuse à conserver et à compacter. La Phase 2 ne fixe pas cet encodage.

| Cas | Résultat requis |
| --- | --- |
| Créations distinctes ou éditions sur des fiches différentes | Union sans dédoublonnage par nom. Deux créations divergentes sous le même identifiant requièrent un conflit. |
| Une seule branche modifiée, ou branches identiques | Prendre le changement unique ou conserver une occurrence de l’état commun. |
| Deux modifications divergentes d’un accès | Conserver les deux versions chiffrées et leur origine. Éviter la recomposition automatique de site, identifiant et secret. Suspendre copie et remplissage automatiques pour cet accès. Résoudre explicitement dans la fiche de droite, avec option de garder les deux sous identités distinctes. |
| Suppression sans modification concurrente | Créer un marqueur chiffré de suppression, ou `tombstone`, avec identifiant, version et filiation. La corbeille locale peut expirer indépendamment. |
| Suppression face à modification ou restauration | Préserver le marqueur et la branche modifiée. Demander un choix. Une restauration intentionnelle crée une nouvelle version rattachée à la suppression. |
| Renommage, fusion, suppression de catégorie, changement d’étiquette | Traiter également les objets vides, les références et les collisions de noms. Préserver les groupes supprimés et distinguer une recréation homonyme. |
| Base inconnue, expirée ou plusieurs branches simultanées | Conserver les ensembles et les branches non résolues. Interdire la publication automatique avant vérification. La résolution doit référencer toutes les origines encore valides et devenir elle-même une version. |

**Rétention.** Conserver les marqueurs jusqu’aux accusés durables des installations actives ou fixer une borne qui oblige les retardataires à repartir d’une base complète. Publier un seuil de compactage authentifié. En deçà de ce seuil, bloquer la répétition de l’ancien journal, conserver les modifications inédites et préparer une revue. Une purge locale volontaire doit aussi avoir un sens explicite pour l’historique distant, les anciens instantanés et les sauvegardes. Une suppression logique ne garantit pas l’effacement des copies antérieures.

### 7.4. Publication, désordre et reprise proposés

1. **Capturer localement.** Sous le verrou du magasin, vérifier l’ouverture confirmée, l’association et le compteur de mutation. Enregistrer de façon récupérable données, intention et progression. Un crash entre le fichier local et le journal doit être détecté. Si la journalisation échoue, permettre le travail local et marquer la base à rapprocher avant toute publication.
2. **Préparer et envoyer.** Libérer le verrou avant le réseau. Séparer le traitement des transferts de la file Auth de capacité un. Regrouper les mutations sans perdre leur identité. Conserver l’opération et les octets scellés dans une file durable chiffrée, cloisonnée par projet, compte et coffre. Un verrouillage arrête l’utilisation des clés et invalide les résultats en vol, sans prolonger l’activité locale.
3. **Publier sous condition.** Dans une seule transaction serveur, sérialiser retrait et publication, vérifier les droits actuels, puis rechercher le reçu unique par coffre, poste et opération. Même empreinte du paquet complet, même reçu. Autre contenu, refus. Pour une opération neuve, exiger parent et registre attendus, époque active et révision suivante. Insérer version immuable, reçu et tête ensemble. Un parent périmé impose relecture et nouvelle fusion. Exclure l’écrasement inconditionnel.
4. **Récupérer après coupure.** Une réponse perdue ne prouve pas l’échec. Lire le reçu avant de renvoyer les mêmes octets. Si l’époque a changé, prévoir une consultation autorisée du résultat historique pour le survivant, sans réautoriser l’ancienne écriture. Si le reçu a expiré, rechercher une preuve dans la chaîne ou demander un rapprochement. Ne pas conclure automatiquement à l’absence d’opération.
5. **Appliquer sans perte.** Vérifier les paquets et préparer un candidat isolé. Recontrôler au dernier moment session, compte, coffre, ouverture, génération, compteur de mutation et tête. Si un changement local est intervenu, recalculer. Écrire, synchroniser, relire et vérifier, conserver un retour local vérifié et avancer le curseur seulement après publication durable. Ne pas renvoyer comme nouvelle mutation les changements distants simplement appliqués.
6. **Automatiser.** Déclencher après mutation durable, ouverture, retour réseau, réveil, renouvellement Auth et réabonnement. Compléter le signal privé par une relecture périodique avec attente progressive et dispersion des tentatives. Une notification vide, répétée, ancienne ou perdue n’est jamais une commande. Rattraper aussi les changements arrivés entre lecture initiale et abonnement. Un seul rattrapage actif par liaison, avec contrôle d’ordre des réponses.

### 7.5. Ce que montrent réellement les simulations

Les six tests existants de `reconcile` et `ledger` couvrent les conflits simples, suppressions explicites, créations indépendantes, base manquante, parent unique, reçu perdu et gel pendant rotation. Quatre observations supplémentaires ont été vérifiées en mémoire sur le même modèle, sans éditer le fichier.

| Observation reproduite | Décision nécessaire |
| --- | --- |
| `reconcile(null, {x: ancienne}, {})` demande une revue. Avec `{}` comme base, il retient x comme création. | Distinguer une base attestée vide d’une base incomplète après compactage. Le modèle seul ne permet pas de trancher. |
| La réconciliation d’une troisième branche avec un conflit existant produit un conflit imbriqué. | Définir identité, ordre canonique et déduplication des branches ainsi qu’une résolution concurrente. |
| `ledger.rotate()` accepte une rotation sans gel préalable ni administrateur. | Établir transitions autorisées, rôles, état intermédiaire, reprise et preuve du registre. |
| Après une première publication puis un retrait et une rotation, le renvoi de l’ancienne opération par le survivant reçoit un refus avant lecture du reçu. | Prévoir le cas d’un accusé perdu au changement d’époque, en conservant le refus des anciens paquets. |

Ces observations portent sur une spécification simplifiée. Le modèle tient une tête et des reçus en mémoire, traite les empreintes comme des chaînes, n’a ni compte ni coffre, et ne vérifie ni signature ni écriture concurrente réelle. **Il reste à démontrer la convergence et la conservation des données.**

## 8. Analyse Supabase et RLS

### 8.1. Schéma effectivement présent

**Contrôle distant en lecture seule.** `app-mdpClave`, région `eu-west-1`, PostgreSQL `17.12`. L’historique retourne uniquement `20261220193234_clave_cloud_vaults`. Les définitions observées concordent avec la [migration du dépôt](../supabase/migrations/20261220193234_clave_cloud_vaults.sql). Vérification des objets installés, sans comparaison octet par octet du texte historique ni réexécution sur le projet.

| Preuve de catalogue | Constat |
| --- | --- |
| `pg_class`, `information_schema.columns`, `pg_constraint`, `pg_indexes` | Seule table applicative observée dans `public`, `clave_vaults`. Trois colonnes obligatoires, sans valeur par défaut. `owner_id uuid`, clé primaire et référence à `auth.users(id) ON DELETE CASCADE`. `revision bigint CHECK (revision > 0)`. `ciphertext bytea CHECK (octet_length(ciphertext) > 0)`. Index unique de clé primaire. |
| `pg_class` et `pg_policies` | RLS active et forcée sur le coffre. Une politique permissive `clave_read_own_vault` de lecture pour `authenticated`, avec `owner_id = auth.uid()` et la déclaration `is_anonymous` égale à `false`. Aucun droit accordé par cette politique si la déclaration manque. Aucune politique d’écriture. |
| `pg_proc`, `pg_trigger`, `pg_publication_tables` | `clave_vault_changed` actif après insertion ou mise à jour, par ligne. `clave_internal.notify_vault_change()` en droits de l’appelant et chemin de recherche vide. Appel à `realtime.send` avec charge `{}`, événement `vault_changed`, sujet `clave:<owner_id>` et indicateur privé vrai. Zéro publication PostgreSQL pour cette table. Aucun déclencheur métier de suppression. |
| `realtime.messages` et `pg_policies` | RLS active sans forçage. `clave_receive_own_changes` autorise la lecture `broadcast` pour `authenticated` quand le sujet de la ligne correspond au sujet courant et à celui du propriétaire non anonyme. Aucune politique cliente d’émission observée. |
| `pg_proc` et relations dans `public` et `clave_internal` | Aucune fonction applicative de publication, vue d’accès, table d’appareils, table d’enveloppes, historique ou journal de reçus dans ces schémas. La seule fonction observée dans ces deux schémas est celle du déclencheur. |

### 8.2. Privilèges et isolation

Contrôle par ACL, `pg_roles`, `has_schema_privilege`, `has_function_privilege`, `has_any_column_privilege` et `has_table_privilege`. Les résultats concernent les privilèges SQL constatés. Ils ne démontrent pas à eux seuls les paramètres d’exposition de la Data API.

| Rôle | Lecture de `public.clave_vaults` | Écriture directe sur le coffre | Limite |
| --- | --- | --- | --- |
| `anon` | Non | Non | Distinct d’une session Auth anonyme portant le rôle `authenticated`. |
| `authenticated` | Oui, ligne propre non anonyme sous RLS | Non | Aucun contrôle de poste, rôle de coffre, niveau `aal2`, état courant de session ou preuve de clé dans le prédicat. |
| `service_role` | Aucun privilège de lecture constaté | Non | Le rôle possède `BYPASSRLS`. Cette capacité ne lui accorde pas à elle seule les privilèges révoqués sur la table. Aucune clé privilégiée ne doit entrer dans le client. |
| `postgres` | Oui | Oui | Propriétaire privilégié avec `BYPASSRLS`. L’E2EE doit tenir même si une copie complète de la base est connue. |

Les trois premiers rôles n’ont ni usage de `clave_internal` ni exécution directe de `notify_vault_change`. Ils disposent d’un privilège d’exécution sur `realtime.send`, fonction en droits de l’appelant. Les ACL de `realtime.messages` incluent des droits d’écriture, soumis aux politiques pour les rôles ordinaires. Ce droit d’exécution ne démontre ni l’exposition d’une route HTTP ni la possibilité d’émettre. Vérifier avec le futur rôle de publication qu’une notification privée arrive effectivement et qu’un client ordinaire ne peut pas en produire. Le test PGlite utilise un substitut.

**Point bloquant avant le premier chiffré.** La RLS sépare les propriétaires ordinaires selon le prédicat observé. Elle ne distingue pas deux installations du même compte. Une session répondant à ce prédicat peut lire la ligne si la voie d’accès est exposée, même après un retrait logique de poste qui ne changerait pas cette politique. Une vérification préalable dans React ou dans un seul service laisserait subsister la lecture SQL directe. Supprimer cette voie ou la soumettre au même contrôle avant tout dépôt réel. Pour une révocation stricte, vérifier la session active et l’autorisation du poste à chaque accès, y compris après déconnexion ou récupération Auth. Voir [sessions Supabase](https://supabase.com/docs/guides/auth/sessions) et [RLS](https://supabase.com/docs/guides/database/postgres/row-level-security).

### 8.3. Limites opérationnelles

- **Version et rejeu.** Le contrôle de positivité ne lie ni deux révisions successives, ni leur auteur, ni leur contenu. Un écrivain privilégié peut remplacer la ligne par une version antérieure ou différente au même numéro. Aucun historique ne permet de vérifier un parent manquant. Ces possibilités ne sont pas accordées au client aujourd’hui.
- **Cardinalité et suppression.** La clé primaire permet au plus un coffre par compte, sans identité de coffre distincte. La suppression du compte supprime la ligne en cascade et le déclencheur ne signale pas ce cas. Distinguer suppression du compte, dissociation, déconnexion, révocation et suppression d’entrée. Ne jamais vider un coffre local sur un résultat distant vide ou interdit.
- **Taille.** Aucune limite métier supérieure sur `ciphertext`. La [limite de champ PostgreSQL 17](https://www.postgresql.org/docs/17/limits.html) de 1 Go n’est pas un budget réseau. `MAX_VAULT_BYTES` borne le fichier local à 256 Mio et `MAX_IMPORT_BYTES` l’import à 32 Mio. `cloud/transport.rs` limite les réponses Auth à 64 Kio, sauf enrôlement à 1 Mio. Les limites de la future route, du plan et des intermédiaires ne sont pas mesurées. Fixer un plafond identique client et serveur, en comptant encodage, manifeste, mémoire de décodage, reprises, quotas et rétention. Au dépassement, suspendre uniquement la synchronisation avec explication.
- **Temps réel.** La conception est compatible avec [Broadcast privé](https://supabase.com/docs/guides/realtime/broadcast), sous réserve de configuration et d’essais. Garder la charge vide et la table hors de Postgres Changes. Les [autorisations Realtime](https://supabase.com/docs/guides/realtime/authorization) sont mises en cache à l’abonnement et réévaluées à la remise d’un nouveau JWT. Un retrait doit rendre l’ancien sujet inutile et protéger le nouveau sujet par l’état actif du poste. Les canaux publics, paramètres globaux et l’acheminement WebSocket n’ont pas été testés. Respecter les [restrictions du schéma Realtime](https://supabase.com/changelog/realtime-schema-locked-down-against-modification).
- **Diagnostics distants.** Le conseiller sécurité signale la [protection contre les mots de passe Cloud compromis](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection) désactivée. C’est une décision de durcissement Auth distincte. Le conseiller performance signale [Auth RLS Initialization Plan](https://supabase.com/docs/guides/database/database-linter?lint=0003_auth_rls_initplan). Les sous-requêtes sont déjà présentes et le test local détecte des plans d’initialisation. Vérifier les plans représentatifs avant toute optimisation. Aucun paramètre ajusté.

### 8.4. Futures migrations à soumettre séparément

Préserver la migration appliquée. Après choix du modèle, prévoir des migrations **additives et revues** pour l’identité des coffres, le registre d’appareils et ses transitions, les liaisons de session, les enveloppes par destinataire et époque, les révisions immuables, la tête et les reçus. Imposer les relations par coffre, l’unicité des opérations et révisions, les bornes, la rétention et les contraintes d’intégrité. Ne stocker aucun champ métier lisible par le serveur.

Comparer une interface transactionnelle SQL strictement bornée avec un service d’autorisation vérifiant les preuves puis appelant une transaction réservée. Dans les deux cas, interdire les chemins directs concurrents, limiter les privilèges et fixer la frontière de vérification des signatures. Une fonction privilégiée exige une revue spécifique du propriétaire, du chemin de recherche, des droits d’appel et des contrôles d’identité. Adapter les politiques de lecture et les sujets privés **avant** de permettre la première écriture. Aucune migration créée ou appliquée par cet audit.

## 9. Risques identifiés et niveau de gravité

La gravité évalue l’impact d’une mise en service prématurée. Elle ne signifie pas qu’un incident a eu lieu. **Critique** bloque toute donnée réelle. **Élevée** bloque l’ouverture aux utilisateurs. **Modérée** exige une décision ou une mesure avant généralisation.

| Gravité | Scénario et effet | Preuve actuelle | Condition de levée |
| --- | --- | --- | --- |
| Critique | Un compte compromis ou un serveur substitue un destinataire et obtient une clé future | `Identity::devices`, absence de registre et d’enveloppes, section 6 | Identités et racine vérifiées hors serveur, approbation explicite, preuve de possession, registre et enveloppes authentifiés. |
| Critique | Un poste retiré reçoit de nouvelles données ou continue à publier | `clave_read_own_vault`, `clave_receive_own_changes`, `ledger` simulé | Toutes les voies contrôlées, gel atomique, rotation complète, ancien sujet abandonné et refus démontré avec une session encore valide. |
| Critique | Divulgation par transfert d’un paquet local, mauvaise destination ou réutilisation de clé et nonce | `Bundle::seal`, `Body`, absence de format Cloud, section 5 | Séparation des clés et du transport, accord sur le format, revue indépendante, contrôles de confidentialité sur données fictives. |
| Critique | Écrasement silencieux, rejeu ou divergence durable de deux postes | Unique ligne `clave_vaults`, `revision > 0`, absence de parent et reçu | Publication conditionnelle, chaîne vérifiée, témoin de progression et stratégie explicite de détection des divergences. |
| Critique | Perte de modifications locales ou de clés lors d’un arrêt, d’une restauration ou d’une rotation | `write_private_file`, `publish`, `verified_replace`, section 5.5 | Reprise testée à chaque étape, aucune publication incertaine, récupération locale toujours disponible. |
| Élevée | Suppression de la mauvaise entrée ou remplacement d’un brouillon | Reproduction en section 7.2, `vaultReducer` et `supprimer_acces` | Vérification de l’identité et de la version de la cible, rejet des actions périmées, préservation des brouillons. |
| Élevée | Résurrection après 30 jours, divergence d’identités ou conflit perdu | `normalize_state`, `merge_backup`, `reconcile` | Identifiants durables, marqueurs indépendants, seuil de compactage, conflits multiples persistants. |
| Élevée | Perte du dernier administrateur, duplication d’une identité par restauration | `recover_with_key` et `storage::Record`, aucune autorité Cloud | Politique de succession, réenrôlement, sauvegarde indépendante et limites de récupération clairement annoncées. |
| Élevée | Déni de service par paquet trop gros, erroné ou incompatible | `MAX_VAULT_BYTES` et seule borne SQL de non-vacuité | Limites avant allocation, vérification stricte, isolement des erreurs sans blocage du coffre local. |
| Élevée | File envoyée au mauvais compte ou retour réseau appliqué après verrouillage | `Auth::handle`, `lock_epoch`, `sessionGeneration` | Cloisonnement de la file, annulation et vérification finale du contexte, tests de changement de compte et de veille. |
| Modérée | Écart entre binaire de développement et distribution, protection Auth facultative absente | `tools/tauri.cjs`, `release.yml`, diagnostics section 8.3 | Revue de la politique de publication et du durcissement, séparée du moteur de synchronisation. |
| Modérée | Fuite de rythme d’usage, coûts de transferts et notifications manquées | `mark_accessed`, `clave_vault_changed`, section 7.4 | Minimisation des métadonnées, regroupement, mesures et rattrapage indépendant de Realtime. |

## 10. Décisions architecturales encore nécessaires

Chaque décision ci-dessous nécessite une validation explicite avant les modifications qu’elle engage. Les orientations sont des recommandations de travail.

| Décision à approuver | Orientation et conséquence |
| --- | --- |
| 1. Périmètre du coffre | Commencer avec un coffre associé par compte est compatible avec la cardinalité actuelle. Prévoir une identité de coffre indépendante pour distinguer suppression et recréation. Décider dès maintenant si plusieurs coffres par compte sont nécessaires. |
| 2. Données répliquées | Valider catégories même vides, fiches, notes, TOTP des entrées, favoris, étiquettes et couleurs. Trancher historique, corbeille, icônes et dernière consultation. Garder les marqueurs nécessaires à la convergence indépendamment de la corbeille. |
| 3. Pouvoir d’administration | Déterminer qui ouvre la première association, autorise, révoque et remplace le dernier administrateur. Définir la réauthentification locale, le niveau MFA Cloud requis et la conduite à tenir en cas de perte de tous les postes. Maintenir le kit exclusivement local. |
| 4. Confiance et distribution des clés | Choisir le mode de vérification hors serveur, le registre, les enveloppes et la stratégie de rotation après revue. Fixer la garantie contre un stockage hostile, l’éventuel témoin indépendant et le comportement si la fraîcheur ne peut être établie. |
| 5. Persistance locale | Comparer le compagnon chiffré et un éventuel format futur sur pannes, coût de reprise, anciens clients et clonage. Aucun changement de format sans mandat distinct, migration et tests. Déterminer le sort de la file après déconnexion volontaire. |
| 6. Versions et conflits | Définir les identités, la causalité, le traitement des opérations groupées et des conflits multiples, la présentation des deux versions et les règles de purge après longue absence. |
| 7. Unité de transfert et capacité | Mesurer l’instantané complet de Phase 2 avant de choisir entre ce modèle et des changements individuels. Approuver limites, quotas, rétention des anciennes versions et des reçus, fréquence et objectifs de délai. |
| 8. Accès serveur et lancement | Choisir la frontière de validation serveur, les privilèges, la preuve d’appareil, les mécanismes de retrait et le sujet privé. Approuver séparément le schéma de test, tout déploiement distant et l’ouverture progressive des écritures. |

**Invariants hors arbitrage.** AES-256-GCM et Argon2id existants inchangés, maître strictement local, aucun secret de déchiffrement exploitable par Supabase, code unique de 160 bits et PDF préservés, récupération Auth indépendante, consultation et édition locales toujours possibles sans réseau.

## 11. Plan d’implémentation recommandé, étape par étape

| Étape future | Travail et condition de passage |
| --- | --- |
| 0. Valider le contrat | Acter les invariants, objets inclus, menace serveur, droits, perte de tous les appareils et portée du premier lot. Rédiger les états et transitions attendus, y compris les refus. Aucun changement distant. |
| 1. Écrire les tests de cible et de filiation | **Premier travail de code après accord** dans `tests/unit/vaultReducer.test.js`, `tests/unit/external-vault-sync.test.js` et les tests Rust de `store.rs` et `vault_view.rs`. Reproduire B qui devient C après rechargement, une confirmation périmée, une ancienne fiche sans filiation et un renommage d’étiquette concurrent. Exiger maintien de la bonne identité ou désélection, rejet de toute écriture sur un voisin et conservation du brouillon. Utiliser uniquement des jeux de données fictifs. |
| 2. Stabiliser les identités et la fusion hors ligne | Définir versions des objets, mutations et tombstones. Faire converger deux puis trois répliques fictives, y compris opérations groupées, conflits et longues absences. Aucune dépendance à Auth pour l’usage local. |
| 3. Valider les protocoles et la persistance | Examiner formats canoniques, rôles, appairage, signatures, clés, rotation et antirejeu. Comparer les solutions de persistance par injection de pannes. Exiger une revue indépendante avant mise en œuvre cryptographique. |
| 4. Construire le moteur local isolé | Après choix approuvés, réaliser le journal récupérable, le scellement, la validation et l’application locale. Couvrir tous les chemins Rust et l’extension. Tester avec transport en mémoire, sans clé ni donnée réelle. |
| 5. Éprouver le serveur hors production | Après accord sur le schéma, créer de nouvelles migrations uniquement en environnement isolé. Vérifier privilèges, contrôles de session et d’appareil, course retrait/publication, reçus, compactage et cascade. Tester les refus avant les succès. |
| 6. Relier deux clients de recette | Après autorisation de la cible, tester association, retrait, rotation, panne, reconnexion et changement de compte sur données fictives. Valider d’abord le rattrapage sans WebSocket, puis ajouter Broadcast privé et mesurer les délais. |
| 7. Qualifier les parcours réels | Vérifier les systèmes natifs, l’extension, les conflits visibles, les états dégradés, la confidentialité des traces, les volumes et l’arrêt d’urgence des transferts. Le retour au mode local doit fonctionner sans annuler les modifications. |
| 8. Décider de la mise en service | Revue des preuves, migrations et procédure de retour arrière. Obtenir une autorisation distincte pour le projet existant, puis pour les écritures de données réelles. Prévoir un lancement volontaire limité, avec synchronisation désactivable sans perte. |

## 12. Plan de tests et critères de validation

### 12.1. Contrôles effectués pendant l’audit

| Contrôle | Résultat et limites |
| --- | --- |
| `pnpm test:unit` | **114 réussites, 0 échec, 0 ignoré**. Comprend les six simulations de protocole, les tests de kit, les contrôles Cloud et le rafraîchissement local. |
| `python -B tests/test_tauri_static_app.py` | **9 réussites**. Vérifications statiques de la configuration, des permissions, de la séparation IPC et de l’événement navigateur. |
| [tests/sql/verify.mjs](../tests/sql/verify.mjs) et [clave_cloud.sql](../tests/sql/clave_cloud.sql) | **Réussite** avec PGlite 0.6.3 en mémoire, dépendance issue du cache hors ligne dans un répertoire temporaire hors dépôt. Migration locale, deux utilisateurs fictifs, droits, refus d’écriture, isolation, identité anonyme ou incomplète, notifications simulées, plans et cascade. Auth et Realtime sont des substituts. Aucun SQL de test exécuté sur le service hébergé. |
| Vérifications ponctuelles Node en mémoire | Décalage de sélection reproduit, quatre observations du modèle détaillées en section 7.5. Aucun test ajouté au dépôt. Ces vérifications ne sont pas incluses dans le total de 114. |
| Supabase | Historique, catalogues, privilèges et diagnostics consultés en lecture seule. Pas de test authentifié intercomptes hébergé ni d’essai de livraison Realtime. |

**Limites.** Aucune compilation ou suite Rust relancée, aucun test Playwright, WebView2, trousseau natif ou essai physique pendant cet audit documentaire. Les tests de [sessions Rust](../src-tauri/src/cloud/tests.rs), de [MFA](../src-tauri/src/cloud/tests/mfa_flow.rs), du [kit](../src-tauri/src/store/rotation/tests.rs) et les scénarios [Cloud](../tests/e2e/cloud.spec.js) et [récupération](../tests/e2e/cloudRecovery.spec.js) ont été consultés. Les scénarios Playwright utilisent un pont simulé. Les résultats anciens et les validations réelles du propriétaire ne sont pas comptés comme des exécutions nouvelles.

### 12.2. Tests automatisables à créer avant activation

Utiliser des profils et comptes de recette jetables, des données synthétiques distinctes par champ et des horloges contrôlables. Deux appareils logiques se simulent avec deux processus, répertoires, clés et sessions indépendants. Les tests de concurrence doivent aussi tourner sur PostgreSQL 17 isolé avec plusieurs connexions et les vrais rôles SQL. Un modèle à un seul processus ne suffit pas pour conclure à l’atomicité.

| Scénario | Critère de validation |
| --- | --- |
| Deux créations initiales simultanées et rattachement d’un coffre existant | Une seule racine acceptée. Le perdant relit et demande l’association. Une panne ou un refus n’initialise jamais une copie vide. |
| Deux postes connectés, modifications différentes | Les ajouts, catégories, couleurs et modifications indépendantes convergent dans les deux ordres après livraison complète. Aucun doublon, aucune boucle d’envoi. |
| Même entrée modifiée plusieurs fois, dates identiques ou horloges décalées | Les versions successives sont ordonnées par filiation. Les versions concurrentes restent récupérables, sans choix par date ni mélange automatique du compte et du secret. |
| Troisième branche, résolutions concurrentes et brouillon ouvert | Toutes les origines sont conservées jusqu’à résolution valide. Copie automatique et remplissage suspendus pour la fiche concernée. Aucune action sur le voisin après changement de position. |
| Suppression, modification simultanée, restauration et purge | Suppression simple propagée. Conflit explicite si une branche modifie la fiche. Une purge de corbeille ou de catégorie ne ressuscite rien. Tester aussi les catégories vides recréées. |
| Hors ligne plusieurs jours puis au-delà de 30 jours et du seuil de rétention | Travail local toujours disponible. Après retour, contrôle du registre, rattrapage ou nouvelle base vérifiée. Aucune modification locale perdue et aucune ancienne suppression annulée implicitement. |
| Perte, désordre et duplication des signaux ou paquets | Même état final et même nombre de révisions logiques après répétition. Un trou est détecté. La convergence fonctionne aussi sans notification et après expiration du JWT du canal. |
| Réponse perdue après validation, requête répétée ou identifiant réutilisé | Un seul effet et reçu stable pour les mêmes octets. Refus d’un corps différent. Vérifier aussi accusé perdu suivi de rotation ou d’expiration du reçu. |
| Arrêt forcé et disque plein | Injecter avant et après journal, scellement, écriture, synchronisation disque, remplacement, transaction distante, réception et avance du curseur. Au redémarrage, ancien ou nouvel état complet, reprise sans doublon et aucun curseur en avance. |
| Instantanés et changements individuels | Si les deux existent, reconstruction à partir de chaque point de contrôle égale à l’état de référence. Refus des mauvais parents et des opérations déjà incluses. Conservation des modifications non acquittées. |
| Verrouillage, veille, inactivité ou déconnexion en vol | Aucune application tardive ni prolongation de session locale. Aucun transfert au compte suivant. Un échec de déconnexion réseau ne ferme pas le coffre local. |
| Association de B, demande expirée ou modifiée, abandon après distribution | Les clés de B répondent à la preuve vérifiée par A. Une demande en attente n’autorise rien. Une remise incertaine déclenche le traitement prévu pour un secret potentiellement connu. |
| Révocation pendant publication, ancien JWT, canal ouvert et poste hors ligne | Après le retrait validé, zéro nouvelle lecture ou publication autorisée pour le poste, y compris via voies directes. Aucun nouveau contenu déchiffrable par ses anciennes clés. Le gel survit à un arrêt et les survivants reprennent après rotation. |
| Récupération locale, biométrie, changement de maître, kit, sauvegarde et clone | Coffres v4 et v5 lisibles après les opérations autorisées. Le code complet fonctionne avec ses données, chaque moitié seule échoue. La copie restaurée ne peut hériter silencieusement des droits Cloud. Le rétablissement du compte seul n’ouvre aucun coffre. |
| Paquets malformés ou falsifiés | Tester bornes moins un, borne et borne plus un, troncature, signature ou étiquette invalide, mauvais compte, coffre, auteur, registre, époque, parent, version, ID dupliqué et types inconnus. Rejet borné, dernier état valide intact. |
| Deux comptes et plusieurs installations d’un même compte | Exercer en recette les chemins de lecture, publication, historique, enveloppes, reçus et signaux. Tester sans session, compte anonyme, session incomplète, niveau insuffisant, poste en attente et poste retiré. Zéro accès hors périmètre et zéro écriture directe. |
| Confidentialité de bout en bout | Insérer des valeurs sentinelles synthétiques différentes dans maître, code, clés et champs métier. Examiner en environnement isolé le flux avant TLS, les paramètres, corps, traces, messages, erreurs et lignes stockées. Rechercher aussi les représentations encodées. Seuls chiffrés, enveloppes, preuves et métadonnées convenues sont admis pour la synchronisation. Vérifier qu’un client autorisé peut déchiffrer et qu’une copie serveur seule ne fournit aucun secret d’ouverture. |
| Intégrations et charge | Couvrir ajout depuis l’extension, import, restauration, fusion de doublons, remplissage bureau, verrouillage système et partage distinct. Mesurer mémoire, durée, taille et reprise au plafond. L’indisponibilité Cloud ne doit dégrader ni l’ouverture ni l’édition locales. |

Le contrôle par sentinelles détecte des fuites observables. Il doit être complété par la revue de la circulation des clés et des types de données autorisés au transport. Une capture du seul trafic TLS ou une recherche de chaînes négative ne démontre pas à elle seule l’E2EE.

### 12.3. Intégration hébergée et validation physique futures

- **Automatisable sur une cible de recette autorisée.** Utiliser les véritables rôles, la passerelle, des sessions indépendantes et deux clients Realtime privés. Mesurer le délai de convergence avec et sans notification, la reprise après remplacement du jeton et le retrait sur un canal déjà ouvert. Vérifier les différences avec les substituts PGlite, notamment le rôle émetteur et les politiques de canal.
- **Deux appareils physiques A et B.** Vérifier l’association visuelle indépendante, le refus d’une empreinte incohérente, l’installation avec un coffre préexistant, la veille prolongée, le changement de réseau, le retour après révocation et les parcours de conflit en parallèle. Contrôler que le poste retiré conserve l’accès à ses anciennes données locales sans recevoir les nouvelles.
- **Troisième poste C ou troisième profil indépendant.** Retirer B pendant que C est hors ligne. À son retour, C doit pouvoir accéder à la nouvelle époque et préserver ses changements. Tester aussi la perte du dernier administrateur selon la décision retenue.
- **Par système natif.** Sur Windows, macOS et Linux, qualifier les binaires distribués, les trousseaux indisponibles ou verrouillés, la biométrie lorsqu’elle est prise en charge, les relances, les arrêts brutaux et l’extension. Les essais physiques ciblent les interactions nouvelles avec la synchronisation. Les parcours Auth déjà validés n’ont pas à être rejoués pour cet audit.

**Critères de sortie.** Aucun risque critique ou élevé non traité, aucune perte silencieuse ni résurrection, convergence reproductible après livraison complète ou conflit explicite durable, aucun transfert de clair ou de secret de déchiffrement, aucune autorisation résiduelle de poste retiré, récupération locale intacte et fonctionnement hors ligne indépendant. Fixer et mesurer des objectifs de délai, de taille et de mémoire avant la recette. En cas d’échec, maintenir les écritures fermées.

## 13. Conclusion sur la préparation de Clave à la Phase 3

**Clave est-il prêt à commencer l’implémentation de la synchronisation ?**

**Oui pour un premier lot local de tests et de conception, après accord. Non pour l’activation ou l’envoi d’un coffre réel.** La séparation actuelle entre coffre et compte est une base utile. La décision la plus urgente est de définir ce qui identifie durablement une entrée et une installation autorisée lorsque deux copies évoluent séparément.

**Première étape concrète après autorisation.** Formaliser le contrat de cible et écrire le test dans lequel B reste sélectionnée ou est désélectionnée lorsque A disparaît de `[A, B, C]`. Vérifier qu’une action préparée sur B ne peut jamais modifier C. Étendre ensuite ce contrat aux filiations anciennes, à la fusion et aux suppressions, sur des données synthétiques hors réseau.

**Accords à séparer.** Valider d’abord le périmètre et le lancement de ce premier lot. Statuer ensuite sur la confiance, la garde des clés, la reprise après perte, la persistance et la rétention. Soumettre séparément tout changement de format, migration, configuration distante, essai hébergé avec écritures et activation pour des données réelles. Aucun de ces accords n’est présumé.

Le seul ajout au dépôt est ce rapport. Aucun code applicatif, test versionné, fichier de configuration, PDF, format de coffre ou migration n’a été modifié. Aucun changement distant, commit ou envoi Git n’a été effectué.
