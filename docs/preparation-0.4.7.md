# Préparer Clave 0.4.7

Le 1er janvier 2027, les quatre migrations manquantes ont été appliquées sur app-mdpClave.
Les treize versions correspondent au dépôt.
La première sauvegarde quotidienne a été créée et vérifiée. Le contrôle transactionnel sur deux
postes fictifs a confirmé la lecture de leur activité et la gestion croisée des rôles. Chaque
essai a été annulé avant validation de la transaction. Aucun rôle réel n’a été modifié.

La passerelle **clave-gateway v5** est active avec contrôle JWT. Ses cinq fichiers ont été
comparés au dépôt. La sonde a répondu 204 avec la clé publique, après un passage réussi de
Cron. Sans session, les requêtes de synchronisation et de compte ont été refusées.
Le modèle de synchronisation utilise désormais un code à six chiffres. Le contrôle
des aperçus ne confirme ni la livraison du message ni une connexion complète.
Conserver une sauvegarde chiffrée indépendante et vérifier son importation dans un profil vierge.

## Résultats du 1er janvier 2027

| Contrôle | Résultat |
| --- | --- |
| JavaScript, interface et configuration | 171, 305 et 10 tests réussis respectivement |
| Portail web | Reprise après redémarrage complet de Chromium et déconnexion vérifiées avec un profil jetable et Supabase simulé |
| Expiration et renvoi du code | 8 relances isolées réussies après correction de la synchronisation du test |
| Rust | 395 réussis, 10 ignorés par défaut |
| Tests supplémentaires | 5 scénarios Windows isolés réussis et refus confirmé d’un accès Realtime privé sans session |
| Base simulée et client Rust | Deux profils jetables, reprise hors ligne, activité, changement de rôle, restauration et révocation validés |
| Supabase hébergé | Lecture d’activité de deux postes de test, promotions, rétrogradations et consultation de la liste des copies dans des transactions annulées |

Les tests d’interface simulent le moteur et les essais SQL hébergés simulent les sessions.
La réception de vrais codes, une synchronisation entre machines physiques, la biométrie et
la suppression complète d’un compte jetable restent à vérifier sur les applications installées.

## Vérifier la version localement

1. Installer les dépendances avec `pnpm install --frozen-lockfile`. Lancer `pnpm test:unit`,
   `pnpm web:build`, `pnpm check`, `pnpm test:sql` puis `pnpm test:e2e`. Sur Windows, terminer
   chaque exécution Rust avant de recompiler le binaire de test.
2. Exécuter `python -B tests/test_tauri_static_app.py`, `pnpm audit`,
   `npm audit --prefix cloudflare-worker --package-lock-only --ignore-scripts` et
   `cargo audit --file src-tauri/Cargo.lock`.
3. La suite SQL crée une base PGlite en mémoire et deux profils jetables. Elle utilise des
   preuves signées créées par les tests Rust. Les scénarios qui consomment ces preuves
   doivent être lancés par `pnpm test:sql`.

## Base et passerelle

Pour un nouvel environnement, commencer par deux comptes jetables. Comparer les versions de
migration déjà appliquées. Ne pas rejouer une migration déjà enregistrée.

1. Vérifier la correspondance de `20261231014423_clave_profile_photo.sql` avec la migration
   de la photo déjà appliquée. La miniature est privée, sans chiffrement applicatif.
2. Appliquer `20270101210106_clave_email_sync.sql`. Vérifier que la sécurité par ligne
   est forcée pour les tables internes, y compris les validations par e-mail.
3. Appliquer dans l’ordre `20270101210118_clave_daily_points.sql`,
   `20270101210134_clave_device_roles.sql` puis `20270101210145_clave_private_vault.sql`.
   Déployer la passerelle `clave-gateway` correspondante. Vérifier que le rôle
   `authenticated` ne peut plus lire directement `public.clave_vaults`.
4. Dans Supabase Cron, vérifier que la tâche `clave-v6-daily` est active. La migration
   la crée si `pg_cron` est disponible. Sans cette extension, il faut planifier séparément
   l’appel à `clave_internal.archive_daily()` avec un rôle autorisé. Vérifier les résultats
   d’exécution et le nombre d’échecs dans `clave_internal.archive_failures`.
   La sonde de la nouvelle passerelle exige une exécution réussie depuis moins de 35 minutes,
   les droits sur les fonctions d’activité et de sauvegarde et le blocage de la lecture directe
   du coffre. Une première exécution manuelle ne remplace pas le contrôle de Cron.
5. Vérifier les modèles de code, les domaines Turnstile autorisés et la récupération
   avec une application d’authentification déjà associée. Voir la
   [configuration Supabase](configuration-supabase.md). Activer le contrôle des mots de passe
   compromis de Supabase Auth si le forfait le permet. La liste locale des mots courants
   ne couvre pas l’ensemble des fuites connues.

La tâche traite jusqu’à 16 propriétaires par passage, toutes les quinze minutes. Elle conserve
une copie quotidienne par coffre, sur sept jours de sauvegarde en UTC. Les copies résident
dans la même base que le coffre. Une suppression du compte les efface. Une révocation change
la clé active et rend les anciennes copies inaccessibles. Le contrôle serveur vérifie la taille,
le format, la révision et l’empreinte. Seul le client peut vérifier le contenu après déchiffrement.

## Recette sur ordinateurs physiques

- Tester une inscription, une reconnexion après expiration et une récupération Cloud depuis
  les installateurs Windows et macOS. Vérifier Windows Hello, Touch ID et le remplissage natif.
- Mettre à jour chaque poste avant un changement de rôle. Les anciennes versions ne savent
  pas relire les événements de promotion et de rétrogradation. Faire synchroniser les postes.
- Depuis **Mon profil › Compte › Gérer mon compte › Appareils**, nommer un deuxième
  administrateur. Sur ce poste, synchroniser puis rouvrir le coffre avec le mot de passe maître.
  Vérifier la gestion des appareils quand le premier ordinateur est éteint.
- Sur les profils jetables, restaurer une ancienne note. Confirmer sa propagation, la conservation
  des suppressions et le refus de restauration depuis le poste membre. Un changement de site,
  d’adresse e-mail ou de plateforme exclut l’accès concerné de la restauration.
- Révoquer un poste de test puis vérifier le refus de sa prochaine synchronisation, la lecture
  du coffre sur les postes conservés et la création d’une copie à la prochaine date UTC.
- Recharger l’extension 0.6.4 et tester l’appairage après redémarrage, la vérification d’identité,
  le verrouillage, la rotation du code et le refus du code précédent.

## Dépôt et installateurs

Le [jeu de règles de main](../.github/rulesets/main.json) peut être importé dans GitHub après
un passage réussi des quatre contrôles CI. Il exige une demande de fusion et une branche à jour.
Il n’impose pas de deuxième relecteur pour un projet maintenu seul. Il interdit la suppression
de la branche et les mises à jour forcées. L’import active ces règles.

La [publication](../.github/workflows/release.yml) attend la CI. Pour activer les signatures
système, configurer dans GitHub Actions les secrets ci-dessous et la variable
`CLAVE_SIGN_INSTALLERS=1`. Les certificats en base64 doivent tenir sur une seule ligne.

| Plateforme | Secrets GitHub Actions |
| --- | --- |
| Windows | `WINDOWS_CERTIFICATE` (PFX), `WINDOWS_CERTIFICATE_PASSWORD` |
| macOS | `APPLE_CERTIFICATE` (P12), `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD` (mot de passe d’application), `APPLE_TEAM_ID` |

Une fois l’option activée, un certificat manquant, une signature invalide ou une notarisation
Apple absente empêche la promotion de la version. Sans cette variable, le workflow avertit
que la signature système est désactivée. La signature des mises à jour Tauri reste indépendante.
Vérifier aussi les variables publiques `CLAVE_TURNSTILE_SITE_KEY` et
`CLAVE_SUPABASE_PUBLISHABLE_KEY` ainsi que le modèle de récupération par code.
Avant de créer un tag, aligner la version des manifestes et les [notes](releases/0.4.7.md).
Contrôler le manifeste des mises à jour sur Windows, Mac Intel et Mac Apple Silicon.
