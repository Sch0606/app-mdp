# Clave — Phase 2.1, validation de la sécurité

13 décembre 2026 · Clave 0.3.6 · Windows x86-64, Rust 1.96.0, Tauri 2.13.0, Node 24.22.3, pnpm 10.28.2

**Décision proposée — conserver les corrections et garder la validation native ouverte.** La séparation des vues fonctionne dans l’essai Windows avec WebView2. Elle réduit l’exposition passive du coffre. Une fenêtre principale compromise pendant une session ouverte reste un risque élevé. Les tests de presse-papiers injectés réussissent, mais Windows a refusé la création de la station nécessaire au test système isolé. Les autres systèmes n’ont pas été validés nativement.

## 1. Périmètre et méthode

Inventaire des sources suivies et non ignorées, des manifestes et des tests de toutes les parties du dépôt. Lecture ciblée des chemins de données, des déclarations et des gestionnaires de commandes. Essais de non-régression sur des données synthétiques, dont des coffres créés dans des répertoires temporaires. Revue défensive des protections identifiées, sans extraction automatisée de coffre, recherche offensive de contournements ni inspection mémoire d’un profil utilisateur. La revue ne constitue ni une certification ni une lecture ligne à ligne de toutes les dépendances.

Les documents disponibles sont [l’audit du 10 décembre](audit-2026-12-10.md), [l’audit du 12 décembre](audit-securite-2026-12-12.md), [l’architecture](architecture-backend.md) et [la phase 2](phase-2-secrets-2026-12-13.md). Aucun rapport séparé de phase 1 ou de second audit du 13 n’a été retrouvé dans les fichiers Markdown. Les constats de la phase 2 ont été confrontés au code actuel. Le dépôt comportait déjà des modifications locales.

Argon2id, AES-256-GCM, le format persistant, les migrations et la récupération restent inchangés. Dans `store.rs`, seul un test a été ajouté pendant cette phase. Aucun fichier de coffre utilisateur n’a été manipulé.

## 2. Fichiers examinés

- Cœur dans `src-tauri/src/` — `lib.rs`, `store.rs`, `vault_view.rs`, `secure_clipboard.rs`, `health.rs`, `system_lock.rs`, `autofill.rs`, `autofill/channel.rs`, `desktop_autofill/mod.rs`, `desktop_autofill/windows.rs`, `importers.rs`, `share.rs`, `breach.rs`. Vérification des branches conditionnelles et des journaux natifs.
- Configuration dans `src-tauri/` — `Cargo.toml`, `Cargo.lock`, `build.rs`, `tauri.conf.json`, `permissions/clave.json` et les deux fichiers `capabilities/default.json` et `capabilities/desktop-autofill.json`.
- Interface dans `src/` — `App.jsx`, `lib/tauri.js`, `lib/vaultSecrets.js`, `hooks/useSecretField.js`, `hooks/useFlash.js`, `components/vault/{EntryList,EntryDetail,EntryDrawer,entryParts,HealthView,VaultWorkspace}.jsx`, `components/overlays/{ImportPreviewDialog,ShareDialog,RecoveryKitDialog}.jsx`, `components/autofill/DesktopAutofillPopup.jsx` et le pont fictif de `dev/`.
- Validation — `tests/test_tauri_static_app.py`, `tests/e2e/workflows.spec.js`, `tests/unit/vaultSecrets.test.js`, autres suites via leur exécution, `playwright.config.js`, `package.json` et workflows de publication. Les répertoires extension, serveurs de partage, site, bande-annonce et outils ont fait l’objet d’un inventaire et de recherches transversales. Leur audit de sécurité complet est hors périmètre.

## 3. Constats et traitements

La gravité combine l’accès préalable requis, les informations concernées et la portée du défaut. Elle est qualitative.

| Constat | Gravité et preuve | Traitement |
| --- | --- | --- |
| Confirmation de copie prématurée | Moyenne. La liste et la fiche affichaient une coche avant la résolution IPC. Le dialogue de partage considérait une erreur absorbée comme une réussite. Une ancienne valeur pouvait alors être collée. | Corrigé. Le résultat de Rust et la session courante conditionnent le retour positif dans `App.jsx`, `EntryList.jsx`, `EntryDetail.jsx` et `ShareDialog.jsx`. |
| Consultation tardive | Moyenne. Le délai de 30 s débutait après réception. Une demande en attente pouvait donc révéler un champ après cette limite. La perte de focus ne le masquait pas. | Corrigé dans `useSecretField.js`. Départ au clic, temps restant calculé sur deux horloges, annulation sur second clic en attente, perte de focus, page cachée ou quittée. |
| Métadonnée diffusée inutilement | Faible à moyenne. L’événement global `vault-changed` transportait la décision et parfois le nom d’un compte. La fenêtre de suggestions possède une permission d’écoute. Aucune interception réelle constatée. | Corrigé dans `autofill.rs`. Signal vide, réponse détaillée conservée pour l’extension. |
| Confirmation d’un ancien import | Faible, disponibilité. La récupération du lot le retirait avant validation de son identifiant. Une ancienne confirmation pouvait faire perdre le nouvel aperçu. | Corrigé dans `lib.rs` et `vault_view.rs`. Refus du lot différent avant consommation. Aucun accès enregistré n’était effacé. |
| URL d’export non libérée sur exception | Faible. La révocation suivait le clic et pouvait être sautée si le téléchargement échouait. Le contenu est une sauvegarde chiffrée. | Corrigé dans `App.jsx` avec une révocation garantie en sortie de bloc. |
| Comparaison de référence | Durcissement. L’égalité de chaînes ordinaire ne spécifiait pas de comparaison en temps constant. Aucune falsification réussie ni fuite temporelle démontrée. | Longueur canonique de 43 octets puis comparaison `subtle::ConstantTimeEq` à longueur fixe. Le calcul du HMAC reste inchangé. |
| Autorité de la fenêtre principale | Élevée sous hypothèse de compromission. Le contrôle Rust valide session, fenêtre et accès. Il ne prouve ni le geste de l’utilisateur ni la sélection courante. | Risque architectural ouvert. Aucune confirmation systématique ajoutée. Voir section 10. |
| Copies système et mémoire | Impact potentiellement élevé, dépendant de l’environnement. Aucun effacement physique général démontré. | Risque résiduel. Reçus et erreurs testés par injection, limites natives en sections 6 et 9. |

## 4. Cartographie IPC

Les 61 noms ci-dessous proviennent du manifeste de l’application et de son enregistrement Rust. Le contrôle statique vérifie leur concordance. Les permissions des plugins sont distinctes. Les groupes indiquent le contrôle déterminant, sans supposer que chaque branche a été exécutée.

| Périmètre | Commandes | Contrôle ou résultat |
| --- | --- | --- |
| État et utilitaires | `auth_status`, `biometrie_status`, `protection_ecran_status`, `verrouillage_systeme_status`, `generer`, `domaines_2fa`, `url_changement_mot_de_passe` | Accessibles sans session de coffre. État, génération indépendante ou ressources publiques. Certaines opérations peuvent effectuer des requêtes réseau. |
| Ouverture et fermeture | `setup_master_password`, `unlock`, `deverrouiller_biometrie`, `recuperer_coffre`, `lock` | Disponibles selon l’état initial et les preuves demandées. L’ouverture reste provisoire jusqu’au chargement puis à la confirmation. La création peut retourner une clé de secours. |
| Chargement et activité | `charger`, `signaler_activite` | Ticket d’ouverture ou session valide. La confirmation et l’activité passent par Rust. Un état verrouillé sans clé interdit la lecture. |
| Administration | `activer_biometrie`, `desactiver_biometrie`, `creer_cle_recuperation`, `changer_mot_de_passe_maitre`, `definir_verrouillage_systeme`, `definir_protection_ecran` | Session requise. Vérification supplémentaire du mot de passe pour les actions qui la prévoient. La clé de secours générée reste explicitement remise à l’interface. |
| Champs | `consulter_mot_de_passe`, `consulter_notes`, `consulter_cle_totp`, `generer_totp` | Fenêtre principale, référence, clé active et nouvelle vérification à la sérialisation. Retour d’un seul champ ou code. |
| Presse-papiers | `copier_mot_de_passe`, `copier_totp`, `copier_texte`, `copier_code_liaison` | Fenêtre principale et session. Référence pour les deux premiers. Le texte général provient déjà de l’interface. Aucun retour de texte copié. |
| Écriture | `ajouter`, `modifier`, `supprimer_acces`, `fusionner_doublons`, `ajouter_categorie`, `renommer_categorie`, `supprimer_categorie`, `definir_favori`, `marquer_consulte` | Le magasin exige une clé ouverte. `modifier` vérifie en plus la référence. Plusieurs actions restent positionnelles. |
| Versions | `charger_historique`, `charger_corbeille`, `restaurer_corbeille`, `vider_corbeille`, `supprimer_corbeille`, `restaurer_historique` | Session nécessaire pour lire et écrire le document. Métadonnées ou vue réduite. Les positions des versions ne sont pas des références HMAC. |
| Analyse et partage | `analyser_coffre`, `verifier_fuites`, `partager_acces`, `resoudre_icone_site` | Session active. Génération de session contrôlée pour les travaux longs d’analyse et de partage. Le partage vérifie la référence et renvoie un lien sensible. |
| Transfert | `previsualiser_import`, `importer_selection`, `importer_navigateur`, `importer`, `exporter`, `annuler_import` | Session pour les données. Annulation par identifiant possible sans lecture, le verrouillage retire le lot. L’export renvoie une sauvegarde chiffrée. |
| Extension | `autofill_status`, `set_autofill_enabled`, `rotate_autofill_token`, `set_desktop_autofill_enabled` | Session requise. Aperçu masqué du code, modification de configuration ou rotation. |
| Fenêtre de suggestions uniquement | `suggestion_application`, `remplir_application`, `ignorer_application`, `ouvrir_clave_depuis_application` | Étiquette contrôlée dans Rust. Une suggestion peut indiquer le verrouillage. Le remplissage revérifie la sélection et charge le coffre ouvert. Aucun mot de passe renvoyé à la fenêtre. |

La capacité principale regroupe 57 commandes et les permissions de mise à jour, redémarrage, ouverture d’URL, version, ressources et écoute. La seconde a quatre commandes et l’écoute ou la désinscription. Aucune capacité distante ni permission de lecture, d’écriture ou d’effacement direct du plugin presse-papiers. La CSP limite les scripts à l’origine de l’application et interdit les cadres. En développement l’origine configurée est `http://127.0.0.1:1420`. Le test utilise un port local éphémère. Le masquage d’un bouton ne retire pas un droit IPC. Les événements de menu et de verrouillage restent des signaux globaux, les suggestions sont ciblées vers leur fenêtre.

## 5. Références, sessions et mémoire

`vault_view::reference` utilise la clé de vue aléatoire du magasin, distincte de la clé de chiffrement. HMAC-SHA-256 couvre la position et la date de modification puis la catégorie, le nom, l’identifiant, le site, le mot de passe, les notes et la clé TOTP avec longueurs. Encodage base64url sans remplissage. Les favoris, icônes et étiquettes ne sont pas liés à cette référence. Deux contenus identiques au même emplacement et à la même date ne sont pas distingués par une identité historique immuable.

**La référence n’a pas de durée fixe de 30 secondes.** Elle est réutilisable tant que la session et les valeurs couvertes restent valides. L’expiration de la session interdit la lecture, même avant le passage de la minuterie de verrouillage. `lock` renouvelle la clé de vue, retire la clé de session, incrémente la génération et supprime le lot d’import. Les opérations sur le magasin sont sérialisées par mutex. L’essai simultané vérifie cette sémantique, sans garantir l’équité ni le débit.

`SessionReply` contrôle à nouveau la session avant de sérialiser un champ ou un TOTP. `readField` contrôle la génération après l’IPC. Le délai d’affichage de 30 s est une politique d’interface. Le temps écoulé tient compte de l’horloge murale et de l’horloge monotone. Le traitement d’une minuterie peut être retardé par une WebView suspendue. La donnée déjà sérialisée ou copiée ne peut pas être rappelée. Les champs saisis ou modifiés restent des brouillons jusqu’à fermeture du formulaire. Les codes TOTP visibles suivent leur propre cycle.

Le document est encore déchiffré en Rust pour une opération ciblée. `VaultState`, `Scoped`, `Batch` et plusieurs tampons utilisent un nettoyage à la libération. Les chaînes immuables de JavaScript, les sérialisations intermédiaires, les allocations des bibliothèques et les copies système restent en dehors d’une garantie d’effacement physique. Les journaux applicatifs examinés concernent notamment la protection d’écran, la fenêtre de suggestions, les événements système et les erreurs techniques. Aucun enregistrement volontaire des valeurs de test n’a été observé dans les chemins examinés. Les traces d’un débogueur, les vidages mémoire et les journaux du système n’ont pas été audités.

## 6. Presse-papiers

`secure_clipboard.rs` conserve une empreinte HMAC avec une clé aléatoire par copie. L’écriture et le remplacement du reçu sont protégés par le même mutex. Une écriture refusée conserve le reçu précédent. Les délais ordinaires sont 0, 30, 60 ou 120 secondes. Zéro désactive la minuterie, pas la demande de nettoyage au verrouillage. Le code de liaison force 30 secondes. La lecture ou la suppression peut échouer, le reçu reste alors disponible pour une nouvelle tentative. Les fonctions injectables `write_with` et `clear_with` servent aux essais. Le chemin de production utilise toujours le plugin natif.

La comparaison et la suppression sont deux opérations système distinctes. Un autre logiciel peut intervenir entre elles. Une copie tierce de texte identique est indiscernable. Une suppression réussie de la valeur courante ne retire pas les copies déjà historisées.

- Windows — les [formats d’exclusion Microsoft](https://learn.microsoft.com/en-us/windows/win32/dataxchg/clipboard-formats) distinguent historique et synchronisation. Le chemin actuel du plugin utilise l’écriture texte standard. Clave n’impose pas ces exclusions. Leur intégration demande une validation réelle avant diffusion.
- macOS — le [presse-papiers universel Apple](https://support.apple.com/en-us/102430) peut transférer du texte à un autre appareil. Cette configuration n’a pas été testée.
- Linux — un gestionnaire tel que [Klipper](https://docs.kde.org/stable_kf6/en/plasma-workspace/klipper/preferences.html) peut conserver l’historique entre sessions. Les sélections X11 et les environnements Wayland doivent être vérifiés séparément.

## 7. Importation et exportation

`App.jsx` lit avec `File.text()` le fichier choisi, limité à 32 Mio. Le texte en clair d’un CSV, XML ou JSON de gestionnaire passe donc par JavaScript et l’IPC. Rust traite les candidats et renvoie des métadonnées. L’aperçu utilise des nœuds de texte React. Les erreurs des parseurs JSON et XML sont reformulées, certaines erreurs techniques CSV sont encore propagées. L’absence de toute donnée sensible dans chaque chaîne d’erreur n’est pas démontrée. Les vues de site et les identifiants restent des données personnelles.

Le lot est consommable une fois, supprimé au verrouillage ou à l’annulation et refusé après cinq minutes. Un fichier interrompu avant soumission n’est pas écrit par l’interface dans un fichier de travail applicatif. La sauvegarde chiffrée passe par un Blob et une URL temporaire révoquée même en cas d’exception. Le navigateur peut gérer ses propres fichiers de téléchargement. Aucune analyse forensique du disque n’a été menée.

À étudier avant de modifier ce flux, un sélecteur de fichiers natif limité à une opération, une lecture bornée en Rust et un identifiant temporaire sans chemin libre fourni par la WebView. Pour l’export, associer la destination et le consentement au même dialogue natif. Préserver la sélection d’entrées, les messages d’erreur, les anciens formats et l’annulation.

## 8. Résultats de validation

| Exécution | Résultat et portée |
| --- | --- |
| `pnpm check` | 154 tests Rust réussis, aucun échec dans la suite courante. Deux nouveaux essais Windows à lancer séparément, effectivement exécutés ci-dessous. |
| `pnpm test:unit` | 85 réussis. Inclut l’invalidation d’une réponse en transit et la remise à zéro de l’état du coffre. |
| `python -B tests/test_tauri_static_app.py` | 6 réussis. Manifeste, séparation des capacités, absence de permission de presse-papiers et charge utile vide du signal de rafraîchissement. |
| `pnpm web:build` | Réussi. Avertissement de taille de certains fichiers JavaScript. |
| `pnpm test:e2e --workers=3` | 89 réussis sous Chromium avec pont Tauri simulé, y compris les trois nouveaux scénarios. |
| `native_validation::windows_ipc` | Réussi avec deux WebView2 réelles, un serveur local de test et un magasin temporaire. |
| `native_validation::windows_clipboard` | **Échec de préparation**, erreur Windows 5 à `CreateWindowStationW`. Aucun essai d’écriture ou d’effacement sur le presse-papiers personnel. |
| `git diff --check` | Aucune erreur signalée. |

Nouveaux cas Rust et résultats observés

- `concurrent_reads_preserve_binding_and_reject_forged_references` — quatre lecteurs synchronisés, trois lectures par lecteur, altérations du début, milieu et dernier octet, substitution de catégorie, trois verrouillages et réouvertures, modification des notes. Les lectures autorisées réussissent et les références invalides sont refusées.
- `corrupted_ciphertext_blocks_selection_and_relocks_on_reload` — refus à l’expiration, altération synthétique du contenu chiffré, échec de rechargement, absence de clé et document altéré non écrasé.
- `stale_import_does_not_consume_new_preview_and_lock_cancels_it` — ancien lot refusé sans perdre le nouveau, deuxième consommation refusée, verrouillage libérant le lot.
- `failed_copy_and_busy_clipboard_preserve_cleanup_until_retry` et `concurrent_copies_leave_only_the_last_receipt` — quatre écritures concurrentes, reçu final cohérent, écriture refusée, lecture indisponible, échec de nettoyage, nouvelle tentative et préservation d’un contenu externe. Tests avec opérations système injectées.
- `late_reply_is_rejected_even_after_unlock`, les tests de projections publiques, d’interruption de session, de sauvegardes historiques et du vecteur TOTP ont été rejoués sans modification des attentes.

Dans `tests/e2e/workflows.spec.js`, vérification de l’absence de coche de réussite après erreur, du masquage après 30 s sous horloge contrôlée, de la perte de focus, du rejet d’une réponse tardive et de la révocation d’URL après un échec de téléchargement. Le scénario de rafraîchissement fonctionne désormais avec un événement vide.

## 9. Validation native et procédure de reproduction

Le module Windows `src-tauri/src/native_validation.rs` est réservé aux tests de débogage. Les fonctionnalités Windows supplémentaires dans `src-tauri/Cargo.toml` sont des dépendances de test. L’essai n’exécute pas le démarrage de production. Il enregistre cinq gestionnaires réels, utilise un répertoire WebView temporaire et deux fenêtres invisibles. La fenêtre principale charge une vue réduite, consulte le champ synthétique, verrouille, puis reçoit un refus pour l’ancienne référence. La seconde obtient sa commande de suggestion mais reçoit un refus pour `auth_status` et `charger`. Le test vérifie les rejets, sans attribuer toutes les erreurs à une couche précise. Le binaire empaqueté, les origines distantes et les invites biométriques restent à tester.

Sur une machine de test avec WebView2 et les outils de compilation MSVC, exécuter chaque commande dans son propre processus depuis la racine.

```powershell
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib native_validation::windows_ipc -- --ignored --exact --nocapture
cargo test --locked --manifest-path src-tauri/Cargo.toml --lib native_validation::windows_clipboard -- --ignored --exact --nocapture
```

Le second essai requiert une [station Windows privée, dotée de son propre presse-papiers](https://learn.microsoft.com/en-us/windows/win32/winstation/window-stations). La session interactive avait déjà des formats présents, dont le contenu n’a pas été lu. Le processus enfant s’arrête en l’absence de station isolée. Aucun repli sur la session personnelle. Dans une machine de test compatible, vérifier deux copies, le remplacement par un autre texte, puis l’effacement au verrouillage.

Les trois vérifications `cargo check --locked --manifest-path src-tauri/Cargo.toml --target CIBLE --lib` ont échoué avec le code 101 dans les dépendances natives. Linux x86-64 exige une configuration de compilation croisée de `pkg-config` pour GLib, GObject et GIO. La distribution WSL disponible n’a pas fourni Cargo, Rust, pkg-config ni Xvfb lors du contrôle. macOS Intel et Apple Silicon bloquent dans `objc2-exception-helper` faute de compilateur `cc` pour ces cibles. Ces résultats ne valident pas le code sur les systèmes concernés.

Procédure complémentaire dans une machine virtuelle ou un compte neuf sans profil Clave existant, avec des données exclusivement synthétiques

1. Installer les [prérequis Tauri](https://v2.tauri.app/start/prerequisites/), Rust stable et la version de pnpm indiquée par le projet. Sur Ubuntu 24.04, prévoir notamment `build-essential pkg-config libwebkit2gtk-4.1-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev curl wget file`, une session graphique et les dépendances de compilation CMake. Sur chaque Mac, installer les outils Xcode et contrôler `xcrun --show-sdk-path`.
2. Contrôler `rustc -vV`. Exiger un hôte correspondant à `x86_64-unknown-linux-gnu`, `x86_64-apple-darwin` ou `aarch64-apple-darwin`, sans émulation pour la validation native. Exécuter `pnpm install --frozen-lockfile`, `pnpm web:build`, `pnpm check`, `pnpm test:unit`, `pnpm exec playwright install chromium` puis `pnpm test:e2e`. Les deux tests Windows sont spécifiques à Windows.
3. Construire avec `pnpm tauri build --no-bundle`. Lancer le binaire du profil de test. Créer deux accès fictifs, un TOTP et une note. Exporter une sauvegarde synthétique avant les essais. Sur macOS vérifier les autorisations d’accessibilité. Sous Linux répéter sous X11 et Wayland.
4. Vérifier la copie après 30, 60 et 120 s et délai désactivé, le remplacement par une valeur tierce, la fermeture, le verrouillage, la veille et la reprise. Distinguer le contenu courant des historiques et de la synchronisation. Vérifier que le mot de passe n’apparaît pas dans la fenêtre de suggestions, que les actions expirées échouent et que le coffre reste fermé après verrouillage. Reproduire le contrôle IPC avec une application de test exécutée sur le fil principal macOS ou Linux.
5. Annuler un import, présenter un nouveau lot, verrouiller pendant une opération, puis restaurer la sauvegarde dans un second profil vide. Consigner versions, architecture, résultat par scénario et écarts sans capture de secrets.

## 10. Risques résiduels et décisions recommandées

**Priorité haute.** Une consultation répétée est autorisée pendant la session. React reçoit les références des accès affichables. Rust ne reçoit aucune preuve indépendante de sélection ou de geste humain. Une compromission de la fenêtre principale pourrait donc entraîner une divulgation progressive de plusieurs accès, potentiellement du coffre entier. Le test de répétition confirme la réutilisation légitime, pas une extraction générale. Les 30 secondes n’invalident pas la référence. Les paramètres d’activité, le partage et l’export doivent être inclus dans le même modèle de confiance. La sauvegarde est chiffrée mais la décision de la créer et la saisie de son mot de passe relèvent encore de l’interface.

Évaluer une autorisation délivrée par un dialogue natif distinct de la WebView, liée à la session, à l’action et au contenu ou à la destination, consommée une fois et annulée au verrouillage. Commencer par les exports, les révélations de clés TOTP et les opérations inhabituelles sur plusieurs accès distincts. Préserver le parcours quotidien de consultation et copie. Mesurer les faux positifs, l’accessibilité et l’effet d’une session suspendue avant d’introduire une limite. Une simple minuterie JavaScript ou une limite de fréquence ne fournit pas de preuve de consentement.

**Avant diffusion.** Terminer les essais natifs de presse-papiers et les essais sur macOS et Linux. Examiner la liaison des mutations positionnelles à une version d’accès ou d’historique pour éviter les erreurs en cas de réordonnancement. Faire contrôler indépendamment les frontières d’autorisation Tauri, le protocole d’appairage et les courses entre vérification, sérialisation et livraison. Les tests de cette phase ne démontrent ni compromission effective d’un poste, ni absence de toute fuite, ni sécurité cryptographique certifiée.
