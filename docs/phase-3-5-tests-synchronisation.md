# Clave Cloud 3.5 — Résultats et première synchronisation synthétique

## Ce qui a réellement été testé

| Périmètre | Résultat et limites |
|---|---|
| `pnpm test:unit` | 127 réussites. Contrats IPC, Auth, session, identité, sécurité, passerelle et régressions de l’interface |
| `pnpm check` | 319 réussites, zéro échec. Les six essais natifs déjà séparés par le dépôt sont détaillés ci-dessous |
| `pnpm web:build` | Compilation réussie. Avertissement de taille du module de robustesse des mots de passe |
| `pnpm test:e2e` | 172 réussites en 5 min 30 s, dont les deux thèmes, gestion des demandes et regroupement des reprises. Pont Tauri simulé. La première copie de test omettait les scripts de l’extension. Cas rejoué seul, puis suite complète réussie avec ces scripts |
| Deno 2.5.6 | Neuf essais de la passerelle, vérification de types du point d’entrée et analyse statique des trois sources réussies. Les neuf cas sont également exécutés dans la suite JS |
| PGlite 0.6.3 | Installation des cinq migrations, publication, récupération, contrôles d’accès, reprise, rotation et annulation. Exécution séquentielle |
| PostgreSQL 17.12 | Mêmes scénarios, connexions TCP indépendantes sur 127.0.0.1 et concurrence réelle avec attente de verrou observée |
| Windows | `pnpm tauri dev --no-watch --config …` dans une copie temporaire, identifiant d’application, port, cible Cargo et profil WebView distincts. Fenêtre Clave réactive et Vite HTTP 200. Aucune connexion au compte personnel |
| Supabase hébergé | SQL et fonction déployés et vérifiés. Sonde SQL réussie et refus sans session vérifiés. Aucune publication authentifiée ni lecture positive de document |

Les tests Windows lancés séparément couvrent l’identité et les sessions du trousseau sur des emplacements aléatoires, l’OTP avec Auth fictive puis un second processus WebView2, les refus IPC et la disponibilité de Windows Hello sur une cible de test. Ces cinq essais passent. Le sixième, `windows_clipboard`, échoue à la création exclusive de la station privée avec l’erreur Windows 5. Ce blocage [déjà rencontré](phase-2-cloud-report.md) survient avant tout accès au presse-papiers. Réessayer sur une station de validation compatible. Aucun changement de privilèges ou de test ignoré.

## Premier essai local, sans compte

Avec les dépendances usuelles du dépôt, exécuter `pnpm check --lib sync_flow` depuis la racine dans un terminal sans variable CLAVE_TEST_DESKTOP_SQL. Les deux tests contrôlent le refus d’activation sur un coffre non vide ou verrouillé, puis deux répliques locales chiffrées, leur rattachement, une suppression et la présentation d’un état ancien. Cette commande seule ne teste pas le serveur.

Pour le parcours complet, ouvrir PowerShell 7 sur Windows x64, depuis la racine, avec Node 24, pnpm et Rust. Le banc installe ses dépendances dans un dossier temporaire. L’accès au registre de paquets est le seul besoin réseau externe lors de la préparation. Les tests ne prennent ni adresse de base externe, ni clé Supabase, ni compte réel. Ne pas activer CLAVE_SYNC_TEST pour ce banc.

```powershell
$repo = (Get-Location).Path
$build = cargo test --manifest-path src-tauri/Cargo.toml --locked --lib --no-run --message-format=json
if ($LASTEXITCODE) { throw 'Compilation impossible' }
$exe = ($build | ForEach-Object { $_ | ConvertFrom-Json } |
  Where-Object { $_.target.name -eq 'clave_lib' -and $_.executable } |
  Select-Object -Last 1).executable
if (!$exe) { throw 'Binaire de tests absent' }
$lab = Join-Path $env:TEMP ('clave35-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $lab | Out-Null
$ancien = $env:CLAVE_TEST_DESKTOP_SQL
Push-Location -LiteralPath $lab
try {
  Set-Content -LiteralPath 'package.json' -Value '{"private":true}' -Encoding utf8
  pnpm add '@electric-sql/pglite@0.6.3' 'pg@8.16.3' '@noble/post-quantum@0.5.4' '@embedded-postgres/windows-x64@17.12.0-beta.19'
  if ($LASTEXITCODE) { throw 'Dépendances indisponibles' }
  foreach ($moteur in @('pglite','postgres')) {
    $options = @()
    if ($moteur -eq 'postgres') { $options = @('--postgres') }
    node "$repo/tests/sql/sync.mjs" @options
    if ($LASTEXITCODE) { throw "Échec SQL sur $moteur" }
    $env:CLAVE_TEST_DESKTOP_SQL = $moteur
    & $exe 'sync_flow::two_profiles_race_offline_and_lost_commit'
    if ($LASTEXITCODE) { throw "Échec Rust sur $moteur" }
  }
} finally {
  $env:CLAVE_TEST_DESKTOP_SQL = $ancien
  Pop-Location
}
```

Le script de base s’arrête en cas d’erreur et ferme les bases à la fin de chaque scénario. Les dossiers temporaires de dépendances et d’instances PostgreSQL contiennent seulement la recette. Sous forte charge, deux initialisations natives ont atteint le délai de 60 secondes. Les passages complets suivants ont réussi sans modifier ce délai. Sur une plateforme sans le binaire Windows, limiter la boucle à PGlite et omettre la dépendance Windows. Cette variante ne couvre pas les verrous entre connexions.

### Résultats attendus et observés

1. Deux profils temporaires génèrent de vraies paires P-256 et ML-KEM indépendantes. Les sessions Auth sont simulées, avec deux identifiants distincts. Les octets de Rust passent par tubes vers la passerelle JavaScript, qui emploie les requêtes SQL des migrations. A crée l’origine. B soumet sa demande, échoue à ouvrir la clé avant approbation, répond au défi puis reçoit son enveloppe. Les dialogues de fichiers ne font pas partie de cette simulation.
2. A publie R1 avec une fiche, une note et un secret TOTP fictifs. Le banc rejette la présence des valeurs sensibles de la fixture dans les requêtes. B ouvre R1 avec son propre maître. A modifie la note. B modifie le courriel hors ligne, rencontre une panne simulée, referme et recharge son fichier chiffré.
3. Pendant la tentative de B sur R1, A publie R2. La passerelle refuse la base périmée par HTTP 409. B recharge R2, fusionne et publie R3. Le banc supprime l’accusé après COMMIT. La reprise relit R3 sans réécriture. Les deux profils conservent la note, le courriel et le TOTP. A révoque B avec rechiffrement atomique. La seule révision suivante est R4, époque 2. Le test vérifie l’exclusion de B et l’absence de défi restant.
4. Dans `tests/sql/sync.mjs`, deux publications signées sur la même base obtiennent une réussite et un conflit. Une autre connexion change la tête ou révoque le membre après la vérification Web Crypto. Le test force aussi un changement d’époque isolé puis une tentative de COMMIT d’un document d’époque future, tous deux refusés. Une dernière transaction reproduit la projection SQL d’une rotation et d’une révocation, bloque réellement une publication signée, puis la libère. La demande devenue interdite reçoit 403. Le contenu de remplacement reste intact.
5. Les contrôles négatifs couvrent l’absence de document, la signature, le mauvais destinataire, un appareil inconnu ou retiré, le défi expiré ou réutilisé, le mauvais SHA-256, la troncature, la mauvaise génération, le recul de révision, la substitution à révision égale et une interruption avant COMMIT. La limite exacte de 4 194 304 octets passe. Un octet de plus échoue. Les révisions supérieures à 2⁵³ restent exactes.
6. Les tests du magasin couvrent la liaison du contexte, les altérations de l’en-tête, du sel, du nonce, du chiffré et du tag, ainsi que l’indépendance des tentatives. Les tests causaux existants couvrent plusieurs fiches, les champs concurrents, les permutations de cinq états, les catégories, la suppression face à une édition, les purges, les restaurations, l’historique et la corbeille. Une réouverture logicielle ne simule pas une coupure d’alimentation physique.

Les régressions SQL incluent `verify.mjs` sous PGlite et les bancs `bootstrap`, `registry`, `challengeAudit`, `transactionsAudit`, `phase332` et `desktop` sur les deux moteurs. Les bancs historiques restent sur leurs versions de référence. Les scripts de sauvegarde évalués dans les anciens bancs sont exclusivement locaux.

```sh
deno check --no-config --no-lock --node-modules-dir=none supabase/functions/clave-gateway/index.ts
deno lint --no-config supabase/functions/clave-gateway/index.ts supabase/functions/clave-gateway/gateway.js supabase/functions/clave-gateway/protocol.js
deno test --no-config --no-lock --node-modules-dir=none tests/unit/cloudGateway.test.js
```

## Déploiement et contrôles hébergés

Projet unique `app-mdpClave`, référence `bpedafhgfqaqunldmoxi`, eu-west-1, PostgreSQL 17.12. Contrôle avant application du projet actif, des quatre migrations et de l’administrateur initial. Les trois premières empreintes du texte distant concordaient directement avec les fichiers. Les 58 instructions de la quatrième concordaient dans l’ordre après prise en compte du découpage de la CLI.

- Les empreintes des cinq fichiers sont fixées dans [migrations.mjs](../tests/sql/migrations.mjs). Le dossier temporaire de déploiement ne contenait que ces cinq migrations. Deux prévisualisations avec exclusion de Vault, sans rôle ni amorçage de données, ont annoncé uniquement [20261226222648_clave_vault_sync](../supabase/migrations/20261226222648_clave_vault_sync.sql). SHA-256 du fichier LF `46ca74a3ea33814fbf233e3141e94f73e0f42b269bbc2e10301474965c552917`. Application confirmée, dernière prévisualisation vide, cinq migrations et neuf instructions de la nouvelle migration comparées au texte local.
- Une seule fonction `clave-gateway`, même identifiant et même URL. Version 1 avant mise à jour, empreinte source `07b1e551de8498985fe932fc84a5aeaa5dbc9ecfb3ff4f9c4c20fdb55b9839c7`. Version 2 ACTIVE après déploiement, `verify_jwt=true`, empreinte du paquet compilé ezbr `384846134839426d9cfbdd3d9d2d9f451f21b603771fc8c28bd71844e9aa76ee`. Les trois fichiers récupérés correspondent au contenu validé localement. Les deux empreintes citées portent sur des objets différents.
- RLS active et forcée sur les neuf tables. Déclencheurs d’origine, de notification et de génération actifs. Contrainte de génération du document différée. Politique de lecture du propriétaire non anonyme intacte. Aucune écriture directe du coffre pour anon, authenticated, authenticator, service_role, clave_registry_writer ou clave_verifier. Seul le dernier de ces six rôles peut appeler sync_vault. Aucun changement de rôle applicatif.
- Le conseiller de santé ne remonte rien. L’avis Auth préexistant sur la protection désactivée contre les mots de passe compromis demeure. Le conseiller de performance relève quatre cas auth_rls_initplan et deux unused_index. Pas de changement d’offre, de configuration Auth ou de suppression d’index.
- Après les essais, un compte confirmé, un Admin actif, racine et identité publique cohérentes, génération 1, une entrée et une enveloppe. Zéro demande, défi, coffre, bucket ou table de sauvegarde. Aucun accès aux clés privées ni aux fichiers du coffre personnel.

### Appels HTTP réels à la version 2

Douze contrôles HTTPS directs puis une sonde supplémentaire depuis le transport natif Rust. Les corps de refus sont synthétiques. Le frontal a arrêté les requêtes sans clé ou avec un Bearer invalide. Les autres contrôles ont atteint la fonction avec la seule clé publiable. Les réponses d’erreur de la fonction sont génériques avec cache interdit.

| Contrôle | Statut |
|---|---|
| HEAD, contrôle SQL du rôle et de ses droits, puis HEAD Rust via safe_fetch | 204 pour les deux |
| Défi sans clé et lecture avec Bearer fictif | 401 pour les deux |
| Amorçage, défi, pull et publish sans session | 401 pour les quatre |
| Lecture avec type de publication et lecture avec génération nulle | 400 pour les deux |
| Publication avec révision non canonique, saut de révision ou document absent | 400 pour les trois |

La sonde effectue une vérification SQL en lecture seule et peut réutiliser son résultat pendant une minute. Les refus sans session ne valident pas la vérification d’une signature métier avec JWT réel, l’exécution hébergée de la publication, la livraison Realtime ou les limites effectives de la plateforme pour un envoi de 4 Mio.

## Recette distante à autoriser séparément

La clé primaire owner_id accorde une seule ligne par compte et le registre associe un coffre à ce propriétaire. Un deuxième profil Windows, un nom de test ou une catégorie factice n’isolent pas une publication. Le compte courant ne contient aucune ligne de coffre. **Ne pas utiliser le compte courant pour ce test.** Aucune création de compte, inscription de B ou publication de contenu n’a été effectuée à distance.

1. Préférer un compte de recette dédié sur le même projet après autorisation explicite de sa création, de l’enrôlement, de la publication et du plan de nettoyage. Préparer deux postes ou profils système distincts, tous deux vierges et réservés à cet usage. Ne pas importer de sauvegarde. S’arrêter si le propriétaire de test possède déjà un document ou si l’origine ne correspond pas à A.
2. Sur ces seuls profils, démarrer une version de développement avec la variable de processus `CLAVE_SYNC_TEST=synthetique`. Suivre le parcours Auth normal de Clave avec ses confirmations et TOTP. Déverrouiller un coffre local neuf sur chaque poste. Appliquer le [parcours de remise directe et d’admission](phase-3-5-moteur-synchronisation-rust.md#deux-ordinateurs-physiques). Vérifier que B n’a aucun accès avant Grant. Une demande refusée reste au journal.
3. Depuis Paramètres › Sauvegarde › Ordinateurs et synchronisation, actualiser A, puis choisir « Activer sur ce coffre de test vide ». Cette action peut immédiatement publier la première révision vide. Actualiser et activer B uniquement après la réussite sur A. Ajouter ensuite sur A une fiche fictive de domaine example.invalid et attendre la fin de l’envoi. Sur B, « Synchroniser maintenant » doit afficher cette fiche.
4. Mettre B hors ligne et modifier le courriel fictif. Sur A, changer la note et publier. Fermer puis rouvrir B, rétablir sa connexion et synchroniser les deux postes. Vérifier les deux propriétés, une suppression, la restauration, l’historique, la dernière réussite et l’absence de révision supplémentaire sur une reprise sans changement. La course précisément chronométrée du 409 reste reproductible dans le banc local.
5. Les effets distants comprennent le compte de recette, ses sessions et facteurs, le journal signé, les enveloppes, une ligne courante chiffrée et des notifications privées. Les effets locaux comprennent les trousseaux, les coffres de test et les fichiers publics d’invitation. Quitter entièrement les deux clients et retirer la variable de processus. La désactivation ne supprime aucune donnée.
6. Prévoir la déconnexion et le retrait des seuls profils et supports d’essai, puis, sur autorisation distincte, la suppression ciblée du seul compte de recette après vérification des dépendances et des cascades. Recompter les objets de cet identifiant et vérifier l’intégrité du compte initial. Respecter les durées de conservation des journaux de plateforme. Une publication sur le compte normal occuperait sa seule ligne, ajouterait des traces au registre et ne disposerait d’aucun nettoyage automatique équivalent. Elle reste suspendue.

## Fichiers de la phase 3.5

Ce relevé distingue les nouveaux fichiers de ceux qui existaient déjà dans le répertoire de travail, y compris les fichiers non suivis avant la phase.

| Domaine | Créations | Modifications |
|---|---|---|
| Transport et reprise | [src-tauri/src/store/rotation/sync.rs](../src-tauri/src/store/rotation/sync.rs)<br>[src-tauri/src/cloud/devices/gateway.rs](../src-tauri/src/cloud/devices/gateway.rs)<br>[src-tauri/src/cloud/devices/sync.rs](../src-tauri/src/cloud/devices/sync.rs)<br>[src-tauri/src/cloud/devices/desktop.rs](../src-tauri/src/cloud/devices/desktop.rs) | [src-tauri/src/cloud/devices.rs](../src-tauri/src/cloud/devices.rs)<br>[src-tauri/src/cloud/devices/bootstrap.rs](../src-tauri/src/cloud/devices/bootstrap.rs)<br>[src-tauri/src/cloud/devices/protocol.rs](../src-tauri/src/cloud/devices/protocol.rs)<br>[src-tauri/src/cloud/transport.rs](../src-tauri/src/cloud/transport.rs)<br>[src-tauri/src/cloud/mod.rs](../src-tauri/src/cloud/mod.rs)<br>[src-tauri/src/store.rs](../src-tauri/src/store.rs)<br>[src-tauri/src/store/rotation.rs](../src-tauri/src/store/rotation.rs)<br>[src-tauri/src/store/causal.rs](../src-tauri/src/store/causal.rs) |
| Bureau et interface | [src/hooks/useCloudSync.js](../src/hooks/useCloudSync.js)<br>[src/components/cloud/CloudSync.jsx](../src/components/cloud/CloudSync.jsx) | [src-tauri/src/lib.rs](../src-tauri/src/lib.rs)<br>[src-tauri/permissions/clave.json](../src-tauri/permissions/clave.json)<br>[src/App.jsx](../src/App.jsx)<br>[src/components/cloud/CloudAccount.jsx](../src/components/cloud/CloudAccount.jsx)<br>[src/components/settings/SettingsView.jsx](../src/components/settings/SettingsView.jsx) |
| Serveur | [supabase/migrations/20261226222648_clave_vault_sync.sql](../supabase/migrations/20261226222648_clave_vault_sync.sql) | [supabase/functions/clave-gateway/index.ts](../supabase/functions/clave-gateway/index.ts)<br>[supabase/functions/clave-gateway/gateway.js](../supabase/functions/clave-gateway/gateway.js)<br>[supabase/functions/clave-gateway/protocol.js](../supabase/functions/clave-gateway/protocol.js) |
| Tests | [src-tauri/src/cloud/devices/tests/sync_flow.rs](../src-tauri/src/cloud/devices/tests/sync_flow.rs)<br>[tests/sql/sync.mjs](../tests/sql/sync.mjs) | [src-tauri/src/cloud/devices/tests.rs](../src-tauri/src/cloud/devices/tests.rs)<br>[tests/e2e/features.spec.js](../tests/e2e/features.spec.js)<br>[tests/unit/cloudGateway.test.js](../tests/unit/cloudGateway.test.js)<br>[tests/sql/migrations.mjs](../tests/sql/migrations.mjs)<br>[tests/sql/gatewaySchema.mjs](../tests/sql/gatewaySchema.mjs)<br>[tests/sql/desktop.mjs](../tests/sql/desktop.mjs) |
| Documentation | [docs/phase-3-5-architecture-synchronisation.md](../docs/phase-3-5-architecture-synchronisation.md)<br>[docs/phase-3-5-moteur-synchronisation-rust.md](../docs/phase-3-5-moteur-synchronisation-rust.md)<br>[docs/phase-3-5-tests-synchronisation.md](../docs/phase-3-5-tests-synchronisation.md)<br>[docs/phase-3-6-plan-realtime.md](../docs/phase-3-6-plan-realtime.md) | — |

## Limites avant un usage personnel

Restent à qualifier le transport CLS6 par une revue indépendante, l’usage sous JWT AAL2 réellement émis, la latence et la taille maximale sur le réseau, les deux ordinateurs physiques avec sélecteurs de fichiers, les refus et rotations en production, une vraie extinction au milieu des écritures et le comportement des trousseaux macOS et Linux. La révocation avec rotation est testée au niveau protocole. L’écran de cette phase gère les demandes et admissions. La connexion PostgreSQL initiale conserve ses privilèges de plateforme. Voir [les risques de l’architecture](phase-3-5-architecture-synchronisation.md) et [le plan Realtime](phase-3-6-plan-realtime.md).
