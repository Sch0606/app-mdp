# Clave Cloud 3.6 — Tests et déploiement

26 décembre 2026 UTC. [Architecture et limites de sécurité](phase-3-6-architecture-realtime.md) · [Intégration du client](phase-3-6-integration-client-realtime.md).

## Contrôles locaux

| Banc | Résultat et périmètre |
| --- | --- |
| `pnpm test:unit` | 128 réussites. Dont la vérification de signature de la lecture conditionnelle, les formats stricts et le lanceur Tauri. |
| `pnpm check` | 322 réussites, zéro échec, sept tests séparés. Les cinq tests locaux Realtime couvrent les signaux, le cycle de session, les rafales, la file et le WebSocket. |
| `pnpm web:build` | Compilation réussie. Avertissement de taille des modules minifiés. |
| `pnpm test:e2e` | 174 réussites avec pont Tauri simulé, dont les états temps réel en clair et sombre. Compilation et tests web sur une copie temporaire des sources sans profil personnel. |
| Deno 2.5.6 | 10 tests de `tests/unit/cloudGateway.test.js` réussis, également inclus dans les 128 tests JS. Vérification des types du point d’entrée réussie. Analyse des trois sources réussie en excluant `no-import-prefix`. La règle par défaut signale les deux imports npm versionnés déjà présents dans `index.ts`. |
| PGlite 0.6.3 puis PostgreSQL 17.12 | Six migrations sur bases jetables. [Banc de synchronisation](../tests/sql/sync.mjs) réussi sur les deux moteurs. Concurrence et observation interconnexion sur PostgreSQL natif. |
| Bureau Rust et passerelle JS | Deux profils synthétiques avec le [banc de phase 3.5](phase-3-5-tests-synchronisation.md). Conflit 409, coupure, réouverture, perte d’accusé, rattrapage, rotation et exclusion du membre. |

Le [banc WebSocket](../src-tauri/src/cloud/realtime/tests.rs) utilise deux extrémités Tungstenite en mémoire et une horloge contrôlée. Il vérifie l’envoi privé, le sujet, le JWT fictif, le refus des événements prématurés et hors sujet, la déduplication, le heartbeat avec et sans accusé, la fermeture, une nouvelle jonction, la demande de rattrapage, le remplacement du JWT et la déconnexion. Les cas limites comprennent la révision maximale PostgreSQL, les chaînes non canoniques, la révision fictive trop élevée, les données interdites, l’ancien signal vide, l’écho avant accusé et une édition en vol. Le test de file contrôle un seul passage actif et l’absence de relance au repos. Les six tests natifs historiquement séparés concernent le trousseau, WebView2, le presse-papiers et Windows Hello. Ils n’ont pas été lancés. La septième sonde, réseau, a été exécutée à part.

Le banc SQL remplace le service Realtime local par une table et une fonction de même interface. Il teste la visibilité sous RLS avec une politique permissive tierce, le propriétaire actif, une session absente ou AAL1, un autre compte, le propriétaire sans registre, un sujet modifié, le rôle anonyme, Presence et l’émission interdite. Une publication validée crée une notification minimale. Une révision identique, un conflit, une annulation avant commit ou un échec au contrôle différé n’en créent aucune. Les lectures avec condition concordante renvoient le numéro et l’empreinte sans document. Le même défi ne peut pas être réutilisé. Un changement de révision ou d’empreinte impose la réponse complète et les vérifications Rust.

Le scénario intégré a réussi sur PGlite et PostgreSQL natif. Après une publication de B à R3 dont l’accusé est perdu, le [pont local](../tests/sql/desktop.mjs) relit les trois notifications sous le rôle authentifié de A et ses politiques RLS. Il remet deux fois la dernière trame à un pair WebSocket en mémoire. La boucle native émet une seule demande automatique pour R3. Le [test à deux profils](../src-tauri/src/cloud/devices/tests/sync_flow.rs) appelle alors le registre, la passerelle, le déchiffrement et la fusion de A. Les deux éditions sont présentes sur les deux postes simulés. R4 est uniquement la rotation consécutive à la révocation. Auth, le serveur Phoenix et le passage de la tâche par Tauri sont simulés dans ce scénario.

## Supabase hébergé

Projet `app-mdpClave`, référence `bpedafhgfqaqunldmoxi`, eu-west-1, PostgreSQL 17.12. Contrôle avant application de l’identité, de l’état sain, des cinq migrations, des permissions, de RLS, du déclencheur et des définitions SQL. Les trois premiers fichiers correspondent aux empreintes distantes. Les deux autres correspondent aux 58 et 9 instructions découpées par la CLI. Les empreintes locales sont fixées dans [migrations.mjs](../tests/sql/migrations.mjs).

- Seule la [migration 20261226233330](../supabase/migrations/20261226233330_clave_private_realtime.sql) a été appliquée. Texte LF local et distant de SHA-256 `af16de06da2ba1ececab0863867d72212df5d7920a5c5cc3f6e83f3630d87c7e`. Six migrations au total. Un seul déclencheur de notification actif, six politiques Realtime dont une nouvelle restriction, RLS active, aucun ajout de la table des coffres à Postgres Changes.
- Après contrôle du projet, de l’historique, des empreintes, de la version 2 et du différentiel des sources, mise à jour de la seule fonction `clave-gateway`. **Version 3 ACTIVE**, identifiant inchangé, `verify_jwt=true`. SHA-256 du paquet hébergé `d3aa1e1b73879df469e488f3208f15b12bed5967c21a10bdc8901f95b2f61e18`. Les trois sources relues sont identiques aux sources validées localement. Le contrôle HEAD a répondu 204, une lecture conditionnelle sans session 401 et une révision non canonique 400.
- Service WSS accessible. Les sondes Node et Rust avec la seule clé publiable se sont vu refuser la jonction d’un canal privé aléatoire par `phx_reply` avec statut d’erreur et motif Unauthorized. La sonde Rust exécute le transport natif avec épinglage DNS et TLS.
- Appels directs de `realtime.send` sur des sujets privés synthétiques hors de l’espace personnel. Une ligne validée conforme avec l’identifiant ajouté par la plateforme et la révision décimale `9007199254740993`. Zéro ligne persistante pour le signal annulé. Deux autres messages isolés ont servi à tester le refus SQL du rôle `authenticated` avec revendications fictives sans registre ou visant un autre sujet, puis la transaction a été annulée. La ligne de la sonde validée suit la rétention de la plateforme.
- Contrôle final agrégé de l’espace utilisateur, un registre et zéro document. Aucune écriture de test dans `clave_vaults`, aucune lecture de données personnelles, aucun changement de compte, d’appareil ou de configuration globale. Aucun bucket, aucune migration de sauvegarde.
- Conseillers Supabase inchangés. Aucun signal de santé, [protection contre les mots de passe divulgués désactivée](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection), [quatre avertissements RLS existants](https://supabase.com/docs/guides/database/database-linter?lint=0003_auth_rls_initplan) et [deux index inutilisés](https://supabase.com/docs/guides/database/database-linter?lint=0005_unused_index).

## Fichiers de la phase

Sept créations et vingt et une modifications par rapport au répertoire de travail initial, qui contenait déjà des fichiers non suivis.

| Domaine | Créations | Modifications |
| --- | --- | --- |
| Rust | [socket.rs](../src-tauri/src/cloud/realtime/socket.rs), [tests.rs](../src-tauri/src/cloud/realtime/tests.rs) | [Cargo.toml](../src-tauri/Cargo.toml), [Cargo.lock](../src-tauri/Cargo.lock), [lib.rs](../src-tauri/src/lib.rs), [store.rs](../src-tauri/src/store.rs), [safe_fetch.rs](../src-tauri/src/safe_fetch.rs), [cloud/mod.rs](../src-tauri/src/cloud/mod.rs), [transport.rs](../src-tauri/src/cloud/transport.rs), [realtime.rs](../src-tauri/src/cloud/realtime.rs), [desktop.rs](../src-tauri/src/cloud/devices/desktop.rs), [sync.rs](../src-tauri/src/cloud/devices/sync.rs), [sync_flow.rs](../src-tauri/src/cloud/devices/tests/sync_flow.rs) |
| Interface | — | [useCloudSync.js](../src/hooks/useCloudSync.js), [CloudSync.jsx](../src/components/cloud/CloudSync.jsx), [features.spec.js](../tests/e2e/features.spec.js) |
| Supabase | [Migration Realtime](../supabase/migrations/20261226233330_clave_private_realtime.sql) | [gateway.js](../supabase/functions/clave-gateway/gateway.js), [protocol.js](../supabase/functions/clave-gateway/protocol.js) |
| Bancs | — | [cloudGateway.test.js](../tests/unit/cloudGateway.test.js), [migrations.mjs](../tests/sql/migrations.mjs), [gatewaySchema.mjs](../tests/sql/gatewaySchema.mjs), [sync.mjs](../tests/sql/sync.mjs), [desktop.mjs](../tests/sql/desktop.mjs) |
| Documentation | [Architecture](phase-3-6-architecture-realtime.md), [client](phase-3-6-integration-client-realtime.md), présent rapport et [plan 3.7](phase-3-7-plan-sauvegardes-cloud.md) | — |

## Limites et validation physique

La lecture de la ligne Broadcast confirme sa persistance transactionnelle. Elle ne démontre pas la livraison WebSocket à un abonné autorisé sur le service hébergé. Aucune session AAL2 réelle utilisée, aucune publication personnelle et aucune activation sur les postes. Le lanceur a été vérifié avec `pnpm tauri dev --help` et les tests unitaires. Aucun démarrage de l’application avec le profil de l’utilisateur. Les essais physiques restent à faire sur un compte de test isolé, avec deux postes autorisés et des données fictives. Vérifier la propagation dans les deux sens, le rattrapage après déconnexion ou veille et la fermeture après verrouillage ou révocation. Les validations macOS et Linux et la revue cryptographique indépendante restent hors périmètre.
