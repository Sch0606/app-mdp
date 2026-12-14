# Clave — Phase 2, architecture des secrets

Revue et validation du 13 décembre 2026. Le périmètre couvre les données du coffre local, leurs copies de travail et les échanges entre Rust, Tauri et React. Les essais utilisent des données fictives et des sauvegardes de test. Aucun coffre utilisateur n’a été ouvert ni migré. Les algorithmes Argon2id et AES-256-GCM et le format du coffre restent inchangés.

## Conclusion

L’ouverture courante du coffre ne sérialise plus les mots de passe, les notes et les clés TOTP vers React. Rust traite les secrets des accès existants et publie des vues spécialisées. Cette séparation réduit l’exposition de masse dans la WebView. La fenêtre principale reste un composant de confiance lorsqu’une session est ouverte.

## Flux vérifiés

| Opération | Ce qui parvient à l’interface | Contrôle et durée |
| --- | --- | --- |
| Liste et résultats de mutations | Nom, identifiant, site, icône, étiquettes, dates, favori, indicateurs de présence, référence | Type de réponse explicite, distinct du modèle de stockage |
| Fiche et formulaire | Uniquement le champ consulté sur demande | Référence liée à la session, à la position et au contenu de l’accès. Masquage demandé après 30 secondes, fermeture ou verrouillage |
| Modification | Envoi des nouveaux champs saisis | Une valeur nulle conserve le champ en Rust. Une chaîne vide efface une note ou une clé 2FA |
| Copie d’un mot de passe, d’un code TOTP ou du code d’appairage | Confirmation, éventuellement durée de validité | Écriture native. Les permissions de lecture et d’écriture directes du presse-papiers ont été retirées à la WebView |
| TOTP | Code courant et secondes restantes | Calcul en Rust, y compris lors de la copie. La clé reste consultable explicitement depuis l’éditeur |
| Santé | Score, alertes, indicateurs par référence et différences entre doublons | Analyse locale en Rust, interrompue en cas de changement de session. Affichage limité à 10 000 paires avec avertissement |
| Historique et corbeille | Plateforme, catégorie et horodatage | Restaurations exécutées côté Rust, résultat réduit à la vue courante |
| Import avec aperçu | Plateforme, identifiant, site, catégorie, lot et position | Sélection validée contre le lot natif. Expiration après cinq minutes, annulation et révocation au verrouillage |
| Remplissage | Suggestions sans mot de passe et aperçu du code de liaison | Remplissage natif ou transmission à l’extension appairée. Le code de liaison complet se copie côté Rust |
| Partage | Lien de partage pour l’accès demandé | Rust vérifie la référence et constitue le contenu choisi. La fermeture invalide l’affichage du résultat |

La référence est calculée par HMAC-SHA-256 avec une clé aléatoire en mémoire renouvelée au verrouillage. Elle permet de refuser un accès remplacé à la même position. Ce contrôle ne prouve pas qu’un humain a cliqué sur un bouton.

La commande de consultation vérifie la fenêtre et la session. Rust contrôle encore la session lors de la sérialisation des champs et des codes TOTP. JavaScript ignore les réponses dont la génération a été invalidée. Une réponse déjà sérialisée peut toutefois se trouver dans les tampons IPC avant que la WebView reçoive l’événement de verrouillage.

## Mémoire et limites

- Le format actuel impose de déchiffrer le document en Rust, y compris pour lire un seul accès. Les rafraîchissements TOTP peuvent donc être coûteux pour de grands coffres. Aucune mesure de performance sur un grand coffre réel n’a été faite.
- Les collections temporaires couvertes par les gardes Rust, les réponses explicites et plusieurs tampons sensibles sont nettoyés à leur libération. Cela ne couvre pas toutes les allocations de bibliothèques, du système, du moteur JavaScript ou du transport IPC. Le masquage n’est pas une garantie d’effacement physique.
- Les métadonnées peuvent être personnelles. Le nom, l’identifiant ou l’URL peuvent contenir des informations confidentielles saisies par l’utilisateur. Les indicateurs révèlent aussi des relations de réutilisation.
- La saisie, la génération d’un nouveau mot de passe dans le formulaire, le fichier d’import lu par la WebView, les codes temporaires visibles, la clé de secours et les liens de partage impliquent encore JavaScript. Le contrôle de force sur une nouvelle saisie reste local au formulaire. Les évaluations de force JavaScript et Rust peuvent différer.
- Rust conserve une empreinte authentifiée temporaire pour reconnaître la valeur copiée. Le nettoyage dépend des permissions, de la disponibilité du presse-papiers et de la minuterie. La lecture puis l’effacement ne constituent pas une opération atomique. Un historique système ou un logiciel tiers peut conserver la valeur. Le délai configuré s’applique aux copies ordinaires, Rust tente d’effacer le code d’appairage du presse-papiers après 30 secondes.
- Une WebView principale compromise peut demander plusieurs consultations pendant une session ouverte. Pour des garanties supplémentaires, évaluer une confirmation native indépendante pour les opérations les plus sensibles. Les contrôles actuels protègent surtout contre l’exposition passive et les réponses obsolètes.

## Fichiers concernés

- Rust et IPC dans `src-tauri/src/` — `lib.rs`, `vault_view.rs`, `health.rs`, `secure_clipboard.rs`, `store.rs`, `system_lock.rs`, `autofill.rs`, `desktop_autofill/mod.rs`.
- Dépendances et permissions dans `src-tauri/` — `Cargo.toml`, `Cargo.lock` pour zxcvbn, `permissions/clave.json`, `capabilities/default.json`.
- Interface dans `src/` — `App.jsx`, `lib/tauri.js`, `lib/vaultSecrets.js`, `hooks/useSecretField.js`, `hooks/useVaultHealth.js`.
- Composants dans `src/components/` — `vault/ActivityList.jsx`, `vault/EntryDetail.jsx`, `vault/EntryDrawer.jsx`, `vault/EntryList.jsx`, `vault/HealthView.jsx`, `vault/SecurityTools.jsx`, `vault/VaultWorkspace.jsx`, `vault/entryParts.jsx`, `overlays/CommandPalette.jsx`, `overlays/ShareDialog.jsx`, `settings/SettingsView.jsx`.
- Démo et tests — `src/dev/demoTauri.js`, `src/dev/demoVault.js`, `tests/unit/vaultSecrets.test.js`, `tests/test_tauri_static_app.py`, scénarios `auth`, `clave`, `features`, `visual` et `workflows` de `tests/e2e/`, tests Rust intégrés aux modules.

## Validation

| Vérification | Résultat |
| --- | --- |
| `pnpm check` sous Windows | 149 tests Rust réussis, dont sérialisation, session expirée, TOTP, appairage, restauration et anciennes sauvegardes |
| `pnpm test:unit` | 85 tests réussis, dont le rejet d’une réponse en transit |
| `python -B tests/test_tauri_static_app.py` | 5 tests réussis, dont séparation des fenêtres, couverture des commandes et permissions du presse-papiers |
| `pnpm web:build` | Réussite avec un avertissement de taille des fichiers JavaScript |
| `pnpm test:e2e --workers=3` | 86 scénarios Playwright réussis avec pont Tauri simulé, dont révélation, copie, édition, verrouillage et analyse indisponible |
| `git diff --check` | Aucune erreur signalée |

Les tests Rust vérifient les structures sérialisées et le refus des étiquettes de fenêtres non autorisées. Playwright utilise un pont simulé. Ces essais ne couvrent pas de bout en bout le routage d’une véritable WebView secondaire ni le presse-papiers du système.

La compilation croisée depuis Windows a été tentée avec `cargo check --locked --lib`. Pour Linux x86-64, les dépendances GLib et GObject exigent une configuration de compilation croisée de pkg-config absente de cet environnement. Pour macOS Intel et Apple Silicon, le compilateur C requis par objc2-exception-helper manque. La validation native reste ouverte sur ces plateformes.

Avant diffusion, tester dans l’application empaquetée sur chaque système le refus des commandes depuis la fenêtre de suggestions, les copies avec et sans temporisation, le remplacement du presse-papiers par une autre application, la veille, le verrouillage et la reprise. Utiliser uniquement des accès synthétiques. Mesurer aussi le coût de l’analyse et des TOTP sur un grand coffre synthétique.
