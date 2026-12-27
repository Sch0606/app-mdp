# Clave Cloud — Rapport de phase 2

20 décembre 2026 · Clave 0.3.9 · Windows · Arbre de travail sur `b4253f9dd03cc54fa1eccd8546c12ad1c4cac83b`

**État de livraison.** Le contrat IPC Windows est vérifié et la reprise de session Auth est disponible sur demande. Le coffre reste indépendant du compte. Aucun transfert, abonnement WebSocket ou mécanisme de révocation d’appareil n’est activé. **La synchronisation reste fermée.** Les validations SMTP, Auth sur deux ordinateurs et Realtime sous deux identités n’ont pas été réalisées.

[Architecture et conflits](architecture-cloud-clave.md) · [Sécurité et secours](securite-cloud.md) · [Configuration](configuration-supabase.md) · [Historique](avancement-cloud.md) · [Audit initial](audit-pre-phase-2-cloud.md)

## 1. Audit et diagnostic

Relecture du rapport préparatoire puis contrôle du code local, dont les ajouts de phase 1 hors commit. La révision Git seule ne reproduit pas l’arbre testé. Les essais utilisent exclusivement des données synthétiques. Le rapport antérieur reste historique. L’exigence de deux codes indépendants était erronée.

### Windows et WebView2

- **Échec reproduit avant correction.** Une seule des deux fenêtres atteignait la fin du scénario. L’ancien gestionnaire ramenait toutes les exceptions au même titre, sans permettre de savoir quelle étape avait échoué.
- **Cause isolée sous WebView2.** Avec le chemin d’origine conservé, la fenêtre principale a d’abord validé la forme de la réponse, puis signalé `validation-error-reference-type`. L’expression `view.Test[0]` cherchait la catégorie à la racine. Elle était absente. La lecture correcte est `view.categories.Test[0].reference`.
- **Contrat constaté.** `charger` retourne `Snapshot { categories, tags, tagColors }`. `importer_selection` retourne une carte de catégories `View`. `importer` aplatit un `Snapshot` et ajoute `durable`. React charge les instantanés par `loadSnapshot` et traite la vue d’import séparément. Tauri 2.13 fournit `window.__TAURI__.core.invoke`. Son script IPC traite la réponse JSON du protocole et prévoit un repli sur `postMessage`. Le pont JavaScript de Clave restitue directement le résultat. Aucun défaut de sérialisation ou de configuration n’a été observé pour ce cas.
- **Correction ciblée.** Le consommateur défectueux était le scénario natif. Aucun changement de la réponse Rust ou du réducteur de production. Vérification des champs, de la référence réellement consommée, de la non-divulgation du mot de passe, des deux formes d’import, des statuts Cloud hors configuration et des refus depuis la fenêtre de suggestions. Les erreurs indiquent la fenêtre et l’étape, sans argument, réponse ni texte brut d’exception.
- **Presse-papiers.** Windows refuse `CreateWindowStationW` avec un nom explicite, erreur 5, y compris hors bac à sable. [Microsoft réserve le choix du nom aux administrateurs](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-createwindowstationw). Un nom attribué par le système a rencontré une station existante, erreur 183. Cette piste a été écartée. Le test exige une création exclusive dans un processus enfant et vérifie aussi l’absence de `WSF_VISIBLE` avant tout accès. Une [station possède son propre presse-papiers](https://learn.microsoft.com/en-us/windows/win32/winstation/window-stations). Changer seulement de bureau ne suffit pas. Aucun droit modifié et aucun essai sur le presse-papiers courant. L’exclusion de l’historique et l’effacement effectifs restent à vérifier sur une machine de validation compatible.

### Auth, secours et appareils

L’inscription, la vérification par code, le renvoi, la connexion, la rotation et la déconnexion existaient déjà. Les deux jetons disparaissaient à la fermeture du processus. Le serveur fixe et `safe_fetch` restent en place. Le mot de passe Cloud et le code OTP saisis passent par la WebView. Les jetons Auth ne sont jamais renvoyés à React. Aucun champ du maître n’alimente les commandes Cloud. Une saisie volontaire du même texte dans les deux formulaires reste possible.

Le code de secours est un tirage unique de 20 octets, affiché sur deux lignes dans le premier PDF. Il ouvre l’enveloppe de la clé de données. Le moteur authentifie l’état, génère une nouvelle clé et de nouveaux sels, rechiffre puis compare le fichier relu avant remplacement. Le même code reste valide. La récupération retire l’ancien accès rapide. Le PDF ne contient pas les données et ne remplace jamais une sauvegarde. Le premier kit et la saisie traversent React. L’activation d’un remplacement vérifie déjà le PDF dans Rust. Voir [l’audit détaillé du parcours](securite-cloud.md#code-unique-et-perte-du-poste).

Les références HMAC, l’époque de verrouillage, la biométrie et le jeton de liaison de l’extension sont locaux. Aucun registre Cloud de postes, enveloppe de synchronisation ou historique de révisions. Le v5 authentifie tout l’en-tête, y compris l’enveloppe biométrique éventuelle. Supprimer cette partie invalide l’authentification. Dupliquer le paquet lie en outre des choix de protection locaux. Le modèle proposé transfère exclusivement un état logique chiffré.

## 2. Changements et fichiers

| Chemin | Effet de la phase 2 |
| --- | --- |
| `src-tauri/src/cloud/mod.rs`, `transport.rs` | Reprise après validation de l’identité, gestion de la rotation et des échecs, distinction des pertes de réponse ambiguës lors d’un renouvellement. |
| `src-tauri/src/cloud/storage.rs` et `storage/{windows,macos,linux}.rs` | Référence locale non secrète, suspension avant rotation, lecture, remplacement puis effacement vérifiés dans le trousseau natif. |
| `src-tauri/Cargo.toml`, `Cargo.lock` | Activation des API Windows Credentials et dépendance Linux `secret-service` 5.1.0 avec ses dépendances. Réutilisation des liaisons Apple existantes. |
| `src-tauri/src/lib.rs`, `src-tauri/permissions/clave.json` | Initialisation après le greffon d’instance unique. Commande sans argument `memoriser_session_cloud` réservée à la fenêtre principale. |
| `src/components/cloud/CloudAccount.jsx` | Choix explicite après connexion, états de reprise, mode temporaire et avertissement de suppression incomplète. |
| `src-tauri/src/native_validation.rs`, `tests/unit/vaultReducer.test.js` | Diagnostic, régression du contrat IPC et garde supplémentaire sur la station Windows. |
| `src-tauri/src/cloud/tests.rs`, `tests/e2e/cloud.spec.js` | Pannes simulées, redémarrage, substitution, blocage du trousseau, absence de jeton côté interface, parcours dans les deux thèmes. |
| `src-tauri/src/store/rotation/tests.rs` | Test de récupération dans un profil vierge, v4 avec authentification v3 puis v5 avec enveloppe biométrique synthétique. |
| `tests/unit/cloudProtocolModel.test.js` | Modèle de décision isolé des sources de production pour six situations de conflit, de concurrence ou de retrait. |
| `docs/architecture-cloud-clave.md`, `configuration-supabase.md`, `securite-cloud.md`, `avancement-cloud.md`, `phase-2-cloud-report.md` | Conception technique, procédures, limites et résultats. |

**Décision de sécurité.** Le mode mémoire reste le choix initial. Après consentement, le jeton d’accès reste en mémoire et seul le jeton de renouvellement avec son contexte est conservé dans le trousseau. La reprise n’ouvre jamais le coffre. Le marqueur de l’installation ne contient aucun jeton. L’échec d’une écriture ou d’une suppression n’entraîne aucun repli sur un fichier en clair. Voir [le cycle complet et les limites système](securite-cloud.md#persistance-native-facultative).

## 3. Base et service hébergé

Projet unique interrogé, [app-mdpClave](https://supabase.com/dashboard/project/bpedafhgfqaqunldmoxi), `bpedafhgfqaqunldmoxi`, eu-west-1, PostgreSQL 17.12. **Aucune modification distante ni nouvelle migration.** Historique d’une seule migration `20261220193234`. Les droits, contraintes, politiques et le déclencheur du catalogue concordent avec la [migration versionnée](../supabase/migrations/20261220193234_clave_cloud_vaults.sql). RLS forcée sur le coffre, active sans forçage sur `realtime.messages`. Pas d’écriture cliente du coffre ni de droit d’appel direct de la fonction de notification pour `authenticated`.

Le diagnostic du connecteur signale deux politiques pour [Auth RLS Initialization Plan](https://supabase.com/docs/guides/database/database-linter?lint=0003_auth_rls_initplan). Les sous-requêtes sont déjà présentes. Mesurer les plans sous charge réelle avant toute décision. La lecture du catalogue ne prouve pas l’isolation avec des sessions hébergées. Aucun contenu de compte ou de coffre interrogé.

La lecture des paramètres publics d’Auth confirme inscriptions et e-mail actifs, confirmation automatique et utilisateurs anonymes désactivés. TLS 1.3 avec `X25519MLKEM768` mesuré sur cette connexion Node. Le fournisseur termine TLS. [ML-KEM, ML-DSA et SLH-DSA](securite-cloud.md#évaluation-post-quantique-sans-changement-de-primitives) sont évalués séparément pour les enveloppes et signatures futures. Aucun choix applicatif implémenté.

## 4. Résultats automatisés

| Contrôle | Résultat et portée |
| --- | --- |
| `pnpm check --locked --offline -- --test-threads=5` | 213 réussites, 0 échec, 4 ignorés par défaut. Les essais natifs ont été exécutés séparément. |
| `pnpm test:unit` | 106 réussites, dont contrat du réducteur et six simulations de conception. |
| `python -B tests/test_tauri_static_app.py` | 9 réussites, dont séparation des autorisations. |
| `pnpm web:build` | Réussi en répertoire temporaire. Deux fichiers JavaScript dépassent 500 ko après minification. |
| `pnpm test:e2e` sous Chromium | 145 réussites sur 145 en 3,8 minutes, dont 12 scénarios Cloud avec pont Tauri simulé. Trois processus, tests du dépôt, cache Chromium existant et configuration temporaire. Le premier lancement avec serveur enfant n’a pas rendu de bilan et a été interrompu. Le lancement complet avec prévisualisation Vite dans le processus de test a terminé avec le code 0. |
| WebView2, Windows Hello | Réussis séparément. Les deux fenêtres IPC sont validées. Hello teste uniquement le statut et l’absence d’un identifiant fictif. |
| Gestionnaire d’identifiants Windows | Création, relance logique, remplacement, relecture et suppression d’une entrée synthétique réussis hors bac à sable. Le premier essai isolé avait signalé un refus de nettoyage. Aucune entrée personnelle consultée. |
| Presse-papiers Windows | Échec de création de la station privée, erreur 5. Aucun accès au presse-papiers. Les tests de logique locale passent. |
| macOS Intel et Apple Silicon, Linux x86-64 | `cargo check` des trois cibles dans un projet temporaire important les adaptateurs réels avec les mêmes dépendances. Aucun lancement natif ni compilation intégrale de Clave sur ces systèmes. |
| SQL local | `tests/sql/verify.mjs` sous PGlite 0.6.3 en mémoire. Migration existante, isolation des deux comptes, refus, permissions, notifications simulées, plans et cascade vérifiés. |
| Formatage | `rustfmt --check --edition 2021 src-tauri/src/cloud/mod.rs` et `git diff --check`. |

**Régressions détectées pendant le travail.** Trois nouveaux tests Rust ont montré qu’un marqueur interrompu empêchait bien la reconnexion, mais que l’état mémoire initial faisait sauter le nettoyage. Le nettoyage tient maintenant compte de l’emplacement natif dès le redémarrage. Les trois tests passent sans retirer leurs assertions. Une tentative de réédition de liens concurrente a rencontré le binaire Windows encore occupé. La suite intégrale relancée après libération a réussi.

Pour reproduire les contrôles natifs, réserver un profil jetable, fermer Clave et lancer chaque commande séparément. Ne pas modifier les droits de la machine pour faire réussir le contrôle du presse-papiers.

```powershell
cargo test --manifest-path src-tauri/Cargo.toml --locked --offline --lib -- native_validation::windows_ipc --exact --ignored --test-threads=1
cargo test --manifest-path src-tauri/Cargo.toml --locked --offline --lib -- native_validation::windows_hello_availability_and_absent_test_credential --exact --ignored --test-threads=1
cargo test --manifest-path src-tauri/Cargo.toml --locked --offline --lib -- native_validation::windows_clipboard --exact --ignored --test-threads=1
cargo test --manifest-path src-tauri/Cargo.toml --locked --offline --lib -- cloud::storage::tests::native_round_trip --exact --ignored --test-threads=1
```

## Validation manuelle sur deux ordinateurs

**Non exécutée.** Utiliser deux postes indépendants A et B, des profils jetables, la même version du client, une adresse de test autorisée et trois mots de passe synthétiques distincts. Les opérations Auth créent des sessions et consomment des quotas. N’utiliser aucun compte personnel. Conserver les écritures de coffre désactivées.

1. **Préparer.** Vérifier sans modification le [projet et sa configuration](configuration-supabase.md), modèle de confirmation avec `{{ .Token }}`, SMTP, destinataires, quotas, CAPTCHA, durée JWT T, inactivité, limite absolue et option de session unique. Synchroniser les horloges. Utiliser sur les deux postes un binaire compilé avec la clé publiable du même projet ou configurer Cargo sur chaque poste de développement. Quitter les instances existantes. Utiliser Tauri, hors démo.
2. **Inscrire sur A.** Créer un coffre fictif avec un repère A, le verrouiller. Ouvrir Compte Cloud, créer le compte et vérifier l’arrivée d’un code. Si autorisé, tester un renvoi après le délai prévu et la confirmation avec le dernier code reçu. Vérifier que le coffre est encore fermé. Se déconnecter en ligne.
3. **Connecter A.** Se reconnecter avec le mot de passe Cloud. Quitter complètement sans activer la persistance, relancer et vérifier qu’une connexion est requise. Se connecter de nouveau, activer **Rester connecté sur cet appareil**, quitter puis relancer. Exiger une reprise confirmée et un coffre fermé. La croix seule masque la fenêtre.
4. **Connecter B.** Sur profil vierge, se connecter au même compte, activer la reprise puis redémarrer. Revenir au coffre, vérifier que la création est proposée et que le repère A est absent. Créer un coffre B avec un repère différent. Vérifier sur chaque poste que le maître local est requis.
5. **Renouveler.** Maintenir les deux sessions pendant au moins T + 2 minutes depuis la dernière connexion. Corréler localement dans le Dashboard les succès des renouvellements avec deux sessions distinctes du même compte, sans copier leurs identifiants. Sans preuve distincte, résultat indéterminé. Distinguer une éviction due au réglage de session unique.
6. **Couper le réseau sur A.** Quitter et relancer hors ligne, attendre la connexion en attente. Ouvrir le coffre A par son maître puis le reverrouiller. Rétablir le réseau. Vérifier le renouvellement et l’état affiché après le délai de reprise et une actualisation. Refaire après mise en veille au-delà de T.
7. **Déconnecter A en ligne.** Vérifier la déconnexion durable après redémarrage et un renouvellement réussi de B après cette sortie. Refaire en inversant A et B. Reconnecter A puis le déconnecter hors ligne. Exiger l’avertissement de révocation non confirmée et aucune reprise automatique au retour réseau.
8. **Expiration ou révocation.** Utiliser une limite déjà configurée ou une révocation autorisée visant uniquement la session de test. Vérifier au renouvellement le refus, la suppression locale, l’absence de reprise après redémarrage et le maintien de l’accès local. Ne pas raccourcir les durées du projet pour cet essai. Si aucune condition ne le permet, laisser ce cas ouvert.
9. **Tester les trousseaux.** Sur chaque OS, essayer un profil vide, une collection verrouillée, un stockage absent, un arrêt pendant rotation, un refus d’effacement puis un redémarrage et une nouvelle tentative. Vérifier la reprise après déverrouillage, l’absence de bascule implicite de compte et la suppression effective. Pour macOS, inclure le binaire signé distribué. Pour Linux, inclure GNOME Keyring et les environnements compatibles visés.

**Realtime authentifié, validation séparée.** Aucun abonnement implémenté. Prévoir un client de test natif isolé qui s’authentifie lui-même, sans extraire les jetons de Clave. Sous deux identités synthétiques X et Y, vérifier l’accès privé à son propre sujet et le refus de l’autre sujet ou d’un client sans session. Répéter après rotation du JWT, réauthentification du canal et reconnexion. Vérifier l’invalidation des droits en cache. Une preuve de livraison de `vault_changed` avec `{}` nécessite une émission autorisée distincte. Aucune émission ni fixture sur le projet existant pendant cette phase. Voir [l’autorisation Realtime](https://supabase.com/docs/guides/realtime/authorization) et [le protocole](https://supabase.com/docs/guides/realtime/protocol).

**Secours sur deux machines.** Utiliser des profils isolés et un banc de restauration dédié alimenté exclusivement par des données fictives. Refaire sur B la matrice v4 avec authentification v3, v5, demi-code, données absentes, ouverture après redémarrage et refus de l’ancienne biométrie. Aucun parcours d’import direct d’un paquet natif dans l’interface actuelle. Une sauvegarde exportée avec son propre mot de passe vérifie un autre parcours.

Consigner uniquement le poste, le système, la version, l’heure UTC, le scénario, le délai de livraison, le statut expurgé et l’état du coffre. Exclure comptes, identifiants, captures, PDF, codes, mots de passe, jetons et journaux bruts.

## 5. Risques, arbitrages et suite

1. **Qualifier le client.** Terminer les essais physiques, SMTP et Realtime ci-dessus. Une session affichée ne prouve pas le renouvellement. Tester la station privée Windows sur une machine compatible. Un poste compromis dans la session de l’utilisateur dépasse la protection du trousseau. Un refus simultané d’écriture du marqueur et de suppression native ne permet pas de garantir une déconnexion durable.
2. **Approuver le modèle de confiance avant développement.** Décider du rôle des administrateurs, de la perte du dernier appareil et du choix entre sauvegarde indépendante ou extension de reprise avec le seul code actuel. La dernière option nécessiterait une approbation spécifique du changement de secours. Ne jamais présenter le PDF seul comme une sauvegarde.
3. **Faire revoir la conception.** Le [dossier technique](architecture-cloud-clave.md#conception-détaillée-soumise-à-approbation) propose un secret indépendant par époque, une enveloppe par poste, des manifestes signés et une fusion à trois versions. Le choix du stockage local, les suites, les paramètres, les formats, les migrations de clés et toute modification des PDF ou du moteur de récupération exigent un accord préalable.
4. **Éprouver les conflits avant ouverture.** Simuler durablement deux clients, concurrence, rejouabilité des reçus, retour après purge, conflits de suppression, coupures, changement d’époque et retour arrière. Un appareil révoqué hors ligne peut conserver ses anciennes données. La révocation doit bloquer les accès futurs et renouveler le secret partagé. Elle ne garantit aucune suppression distante.
5. **Soumettre séparément le plan SQL et le déploiement.** Décrire chaque migration versionnée, la suppression des accès directs incompatibles, les politiques par appareil, les transactions de publication, la conservation et le retour arrière. Obtenir un accord explicite avant application, changement de configuration distante, écriture Cloud ou activation de la synchronisation.
