# Clave Cloud 3.4 — Validation du client de bureau

**26 décembre 2026. La première inscription manuelle peut commencer.** Utiliser le [parcours de création et de vérification](phase-3-4-amorcage-premier-compte.md) depuis l’ordinateur choisi. Cette conclusion couvre la préparation du poste et de la passerelle. L’envoi réel du courriel, la session Supabase obtenue après TOTP et la création du premier administrateur hébergé restent à constater ensemble.

## Contrôles sur le projet

Les [rapports de déploiement](phase-3-3c-deploiement-edge-gateway.md) et [d’essais hébergés](phase-3-3c-tests-gateway-hebergee.md) ont servi de référence. Les contrôles de cette phase n’ont modifié aucun état métier, paramètre ou secret distant.

| Observation | Résultat |
|---|---|
| Projet et fonction | `app-mdpClave`, `bpedafhgfqaqunldmoxi`, PostgreSQL 17.12. `clave-gateway` v1, `ACTIVE`, vérification JWT active. Les trois sources hébergées correspondent aux fichiers locaux. |
| Migrations | Quatre versions enregistrées, dont `20261226195830_clave_gateway_atomic`. SHA-256 local `f75f020d1f00fbec51ee653db732e2c8555aeadd1e4a99627cb08bc803290c84`. Aucun changement SQL nécessaire. |
| Catalogue | 27 objets comparés à la référence, aucun écart. RLS activée et forcée sur les neuf tables. Lecture du chiffré autorisée au propriétaire sous RLS. Aucun des six rôles contrôlés n’a de droit direct d’écriture sur `clave_vaults`, y compris par colonne. |
| Création | `clave_device_origin` actif, après chaque insertion dans `auth.users`. Fonction `clave_internal.capture_device_origin()` du propriétaire, `SECURITY DEFINER`, chemin de recherche vide. Son exécution à l’inscription a été exercée en local seulement. |
| Auth | Lecture des paramètres publics, comparaison en lecture seule par `supabase@3.7.0 config diff` avec une configuration temporaire, lecture du modèle dans le tableau de bord. Inscription par e-mail ouverte, confirmation obligatoire, OTP de six chiffres, SMTP personnalisé, TOTP activé pour l’enrôlement et la vérification. Le corps du modèle de confirmation utilise `{{ .Token }}`. |
| HTTPS sans session | `HEAD` avec clé publiable, HTTP 204 et exécution Edge constatée par PowerShell et par le binaire Rust avec son client HTTPS et la clé compilée. La sonde vérifie le rôle et les accès SQL en lecture seule et peut mettre le résultat en cache une minute. `POST bootstrapChallenge` synthétique sans JWT, HTTP 401, refus générique avant le traitement SQL. |
| État initial et final | Zéro utilisateur, session, coffre, origine, tête, appareil, entrée, demande, enveloppe, défi d’origine ou défi de registre. Dernier relevé à 21 h 40 UTC. Le [contrôle administrateur](../supabase/operations/verifier_premier_administrateur.sql) ne renvoie aucune ligne sur le projet vide. |

## Raccordement et reprise

Le [travailleur Rust](../src-tauri/src/cloud/mod.rs) et le [transport](../src-tauri/src/cloud/transport.rs) prévoyaient déjà l’inscription et les deux appels à la passerelle. Le premier demande le défi. Le second porte la preuve de possession. L’URL HTTPS est construite depuis l’origine Auth imposée et le chemin `/functions/v1/clave-gateway`. Le transport interdit désormais l’envoi à la passerelle sans jeton. L’interface ne construit pas la preuve.

1. Le [module d’amorçage](../src-tauri/src/cloud/devices/bootstrap.rs) charge ou crée l’identité d’installation avant l’envoi à Auth. Le seul champ supplémentaire de `data` est `clave_device_v1`, l’engagement SHA-256 sur le domaine `signup`, l’identifiant et les deux clés publiques. Le [déclencheur](../supabase/migrations/20261226195830_clave_gateway_atomic.sql) fige les 32 octets à la création. Il ignore les modifications ultérieures du profil. Les clés privées restent dans le trousseau natif.
2. Le témoin local d’inscription dépend désormais de l’installation, du projet et de l’adresse normalisée. L’adresse n’est pas écrite dans ce témoin. Une autre adresse ne déclenche pas l’envoi de l’empreinte. Une ancienne tentative avec le seul témoin global ne suffit plus. Le projet est vide, aucune reprise de compte antérieur n’est prévue.
3. Après l’OTP e-mail, l’association TOTP existante ouvre une session dédiée avec le mot de passe Cloud. Le [contrôle local](../src-tauri/src/cloud/mfa.rs) exige une session disponible, l’émetteur attendu, un compte confirmé non anonyme, le sujet et l’identifiant de session, une échéance valide, le rôle et l’audience `authenticated`, AAL2, un facteur TOTP vérifié et les [méthodes JWT](https://supabase.com/docs/guides/auth/jwt-fields) `password` et `totp`, hors récupération. La passerelle valide indépendamment le jeton auprès d’Auth et PostgreSQL recoupe la session active.
4. Le serveur fournit un défi et un identifiant de coffre logique après comparaison à l’origine. Le client prépare la seule entrée `Create`, rôle `Admin`, époque 1. Il vérifie l’ouverture de sa propre enveloppe avant envoi. Les signatures ECDSA P-256/SHA-256 couvrent l’entrée et la requête liée à la session, au périmètre, à l’opération et au défi. Sous verrou par compte, le serveur vérifie l’origine et consomme le défi après les insertions dans la même transaction. Une preuve fraîche de la même entrée peut obtenir un nouvel accusé sans seconde création.
5. Les tests de régression ont d’abord reproduit deux défauts. Un nouvel identifiant de coffre entraînait une seconde proposition et une reconnexion après succès créait un défi inutile. Le client conserve maintenant dans le trousseau la référence de la proposition, avec le coffre logique, la tête attendue et l’heure du défi, avant de transmettre la preuve. La reprise vérifie le journal signé et exige le même coffre. Un journal manquant ou une tête incohérente bloque le renvoi.
6. La tête confirmée reste distincte de la proposition. Rust compare le numéro et l’empreinte de l’accusé puis relit la tête enregistrée. Une nouvelle connexion avec la tête confirmée ne demande plus de défi initial. En développement, un message fixe signale le premier succès, la reprise transitoire ou le refus sans imprimer de données sensibles. La confirmation locale ne constitue pas un contrôle permanent du rôle actuel.

## Essais locaux

| Campagne | Résultats |
|---|---|
| `pnpm check` | 315 réussites, 0 échec, 6 tests déjà ignorés par défaut. Aucun test supprimé ni nouvel essai ignoré. |
| Windows, trois tests Cloud explicitement relancés avec `--ignored cloud:: --test-threads=1` | 3 réussites, 0 échec. Identité du poste et session dans le trousseau natif sous des noms synthétiques, WebView2 et redémarrage après OTP avec Auth simulé. Les trois autres tests ignorés sont hors de ce périmètre. |
| `pnpm test:unit` | 126 réussites, 0 échec, 0 ignoré. |
| Deno, passerelle | Typage et analyse des trois sources réussis. 8 tests réussis, 0 échec. |
| Scénario d’intégration de bureau | 1 réussite sur PGlite 0.6.3 et 1 sur PostgreSQL 17.12. Quatre appels acceptés, deux rejeux refusés. Après chaque validation, une seule entrée `Create`, rôle `Admin` actif, identité conforme, racine complète, un seul appareil, une enveloppe, aucun défi ni coffre. Reconnexion avec une autre session après perte du premier accusé, puis aucun nouvel appel après confirmation. |
| Bancs SQL existants | 6 sur 6 sur PGlite et 5 sur 5 sur PostgreSQL 17.12. `challengeAudit`, `bootstrap`, `phase332`, `transactionsAudit`, `registry` sur les deux moteurs, `verify` sur PGlite. Refus de la seconde identité, modification des métadonnées sans effet, isolation, RLS, annulation et rejeu. Sur PostgreSQL natif, verrouillage constaté et une seule création concurrente. |
| Deno en HTTP local avec PostgreSQL 17.12 et Auth simulé | 401 sans identité ou jeton refusé. 400 pour méthode, JSON, taille de 524 289 octets, champ manquant ou sauvegardes fermées. Session SQL absente 403 en appel direct. Défi inconnu 403, émission 200, signature invalide 403 avec défi conservé, preuve valide 200, rejeu 403. PID et transaction stables pendant Web Crypto. Pas de repli TLS automatique. |
| `pnpm tauri dev` | Démarrage avec profil isolé et port temporaire, Vite HTTP 200, fenêtre réactive. L’instance de test a été fermée. |
| Playwright Cloud | 32 réussites, 0 échec en 3,0 min sur les deux fichiers Cloud. Construction Vite dans une copie temporaire, accès extérieur bloqué par les scénarios, pont Tauri simulé, deux processus de test. |

Le premier lancement du scénario intégré sur PostgreSQL natif a dépassé le délai de 60 s de `initdb` avant tout test métier. Les relances ont réussi sans modifier ce délai. Les essais SQL et HTTP locaux utilisent des données synthétiques, y compris les validations de sauvegardes existantes dans les bases jetables. Aucun scénario de sauvegarde n’a été exécuté à distance. Docker indisponible sur ce poste. Aucun démarrage local du moteur Edge Supabase.

### Rejouer le test intégré sans compte

Le [scénario Rust](../src-tauri/src/cloud/tests/mfa_flow/desktop.rs) transmet au [banc Node](../tests/sql/desktop.mjs) le champ `data` issu de l’inscription et les corps compacts produits par le client. Les échanges se font par tubes locaux. Les réponses d’Auth sont simulées, la passerelle JavaScript et les quatre migrations s’exécutent réellement dans le banc. Les identifiants de coffre et les défis proviennent de SQL. La vérification SQL du premier administrateur est exécutée en transaction de lecture seule après chaque succès.

Après `pnpm check`, utiliser le chemin absolu du binaire de tests `clave_lib-….exe` affiché par Cargo. Depuis un répertoire temporaire disposant de Node 24, de `pg@8.16.3`, `@electric-sql/pglite@0.6.3`, `@noble/post-quantum@0.5.4` et, pour le banc Windows natif, `@embedded-postgres/windows-x64@17.12.0-beta.19`, lancer dans une session PowerShell dédiée avec `$bin` défini sur ce chemin.

```powershell
foreach ($moteur in @('pglite', 'postgres')) {
    $env:CLAVE_TEST_DESKTOP_SQL = $moteur
    & $bin --exact cloud::tests::mfa_flow::desktop::desktop_signup_otp_totp_and_resume
    if ($LASTEXITCODE -ne 0) { throw "Échec du banc $moteur" }
}
```

Sans cette variable, le test Rust exerce la sérialisation, le contrôle MFA et la reprise avec réponses simulées. La sonde distante du test de transport est également facultative et exige `CLAVE_TEST_GATEWAY_HEAD=1`. Elle ne transmet aucun jeton de compte.

## Limites

Le test de reprise conserve le trousseau synthétique et remplace la session. Les essais Windows distincts vérifient le stockage natif et la reprise du parcours OTP. Aucun test ne prétend avoir délivré un e-mail, créé un compte Supabase, émis un JWT réel ou enregistré un administrateur réel. Le poste initial et son profil restent nécessaires. Le second ordinateur devra suivre un enrôlement distinct. Aucune écriture ni synchronisation de coffre personnel, aucune sauvegarde, aucune modification du kit de secours de 160 bits, de l’interface ou du parcours de récupération.
