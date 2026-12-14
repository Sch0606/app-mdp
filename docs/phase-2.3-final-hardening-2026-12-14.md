# Clave — Durcissement final de la phase 2.3

14 décembre 2026 · Base Git `69692ea` · Windows x86-64

**Bilan.** Les deux parcours d’import de l’application de bureau lisent désormais les fichiers dans Rust. Les mots de passe, notes et graines TOTP du fichier ne transitent plus par la WebView pour préparer l’aperçu. Deux essais natifs Windows ont réussi. L’essai du presse-papiers Windows a été bloqué avant la première copie. La compilation et le comportement de la version modifiée sur Mac et Linux restent à vérifier.

## Périmètre et état initial

Revue des [audits du 10](audit-2026-12-10.md) et [du 12 décembre](audit-securite-2026-12-12.md), de [l’architecture des secrets](phase-2-secrets-2026-12-13.md), des [contrôles 2.1](phase-2.1-security-validation-2026-12-13.md) et de [l’autorisation native 2.2](phase-2.2-native-authorization-2026-12-13.md). Les constats ci-dessous reposent sur les chemins actuels de l’application Tauri, le registre IPC, les capacités des deux fenêtres, les adaptateurs système et les tests. Les données utilisées sont synthétiques. Aucun coffre personnel ouvert, aucun déploiement, aucune publication.

Rust déchiffre encore le document complet en mémoire pour certaines opérations. La liste transmise à React contient les métadonnées et les références HMAC. Les mots de passe, notes et graines sont lus à l’unité. L’historique, la corbeille et les indicateurs de santé ont leurs propres projections. Le remplissage conserve ses chemins dédiés. La revue a porté sur ces frontières et sur les changements ci-dessous. Elle ne constitue pas un audit exhaustif de chaque dépendance ou du système hôte.

## Import et restauration

**Avant.** Les deux champs de fichier HTML lisaient le contenu via `File.text()`. React conservait la sauvegarde et envoyait le texte des exports à Rust. Les parseurs, le lot temporaire et la sélection existaient déjà. L’ancienne commande `importer_navigateur` acceptait aussi un texte sans passer par la sélection. Un CSV irrégulier pouvait être accepté et un champ mal fermé pouvait englober la ligne suivante.

**Après.**

1. La fenêtre principale demande `previsualiser_import` avec le seul booléen `sauvegarde`. Rust ouvre le sélecteur système avec `rfd` sur un fil bloquant, sans tenir le verrou du coffre. Une seule sélection peut être en cours. Aucun chemin arbitraire fourni par JavaScript, aucune permission de système de fichiers ajoutée. Une fermeture sans sélection renvoie un résultat vide. La bibliothèque peut également renvoyer ce résultat si le sélecteur ne peut pas s’ouvrir.
2. Lecture d’un fichier ordinaire, limite de 32 Mio vérifiée avant et pendant la lecture, rejet des changements de taille observés, de l’UTF-8 invalide et des octets nuls. Le BOM UTF-8 initial est accepté. Le tampon est placé sous `Zeroizing`. Aucun fichier intermédiaire en clair n’est créé par ce code. La source reste sur le disque de l’utilisateur.
3. CSV de navigateurs, Bitwarden, LastPass, 1Password, texte délimité par tabulations ou points-virgules, JSON Bitwarden non chiffré et XML KeePass 2 passent par les parseurs Rust. Contrôles supplémentaires des guillemets, largeurs de ligne, colonnes de mot de passe ambiguës et racine XML. Les espaces des mots de passe et des notes CSV sont conservés. Une note ou une graine seule peut être conservée. Les types non pris en charge, lignes sans données utiles, archives et éléments de corbeille écartés sont comptés. Vérifier les champs propres au gestionnaire source avant de supprimer l’original, notamment les champs personnalisés, URI supplémentaires et historiques KeePass.
4. Le lot expire après cinq minutes. L’aperçu contient le lot, les indices, catégories, plateformes, identifiants, sites et le nombre d’éléments écartés. Ces métadonnées peuvent elles-mêmes être sensibles, notamment si un fichier est mal étiqueté. La confirmation envoie uniquement des couples lot et index. Rust refuse la réutilisation, les indices répétés, invalides et les lots périmés. Une sélection ne consomme pas un autre lot. Une annulation identifiée, le verrouillage ou l’expiration libèrent les données. Un retour tardif après sortie des paramètres provoque une annulation.
5. Les lignes sélectionnées sont ajoutées en une écriture atomique. Deux lignes identiques restent deux accès distincts. Aucune entrée existante n’est remplacée. La projection est faite sur l’état enregistré, ce qui supprime la seconde lecture susceptible d’échouer après validation. Si une écriture échoue après consommation du lot, rouvrir le fichier. Une opération déjà validée ne peut pas être rappelée par la fermeture du panneau.
6. La sauvegarde reste en mémoire Rust jusqu’à confirmation par mot de passe, annulation, expiration ou verrouillage. Une erreur de mot de passe permet de réessayer pendant la validité du lot. La restauration v1 à v3 garde la fusion existante. Elle ignore les accès de même contenu dans la même catégorie selon `same_entry_content`, qui ne compare pas les étiquettes, dates et favoris. Le dialogue précise le traitement des doublons.

Par précaution, la limite ajoutée est de 50 000 candidats, ou 50 000 entrées avant filtrage pour KeePass, avec un budget de 32 Mio pour les chemins de groupes KeePass et les noms de dossiers répétés de Bitwarden. Un dépassement refuse l’ensemble, sans import partiel. Ces bornes ne constituent pas une limite globale de mémoire des bibliothèques. Un fichier délimité mal formé auparavant toléré peut désormais nécessiter une correction.

## Exposition à l’écran et en mémoire

- Les changements de catégorie, de vue et l’ouverture des paramètres ferment l’éditeur et le partage. Le mot de passe généré à la création reste dans le formulaire. Le brouillon visible est remasqué après 30 secondes ou à la perte de focus. La saisie en cours reste éditable jusqu’à la fermeture. Correction orthographique et suggestions sont limitées sur les champs sensibles.
- Le hook de consultation invalide la demande au changement de référence ou de commande et au démontage. Un ancien minuteur ne masque pas une consultation plus récente. Les contrôles de session et les deux horloges restent actifs. Un dialogue natif peut prendre le focus pendant une demande.
- Rust fournit l’échéance absolue du code TOTP. Une réponse expirée est ignorée. La page masquée abandonne la valeur et les rafraîchissements en cours. Une nouvelle demande explicite reste possible. Les délais JavaScript dépendent de l’exécution effective de la WebView.
- Le champ du mot de passe de sauvegarde est vidé dès la confirmation. L’export transmet encore le document chiffré à React pour le téléchargement. L’URL temporaire est révoquée même en cas d’erreur. Le passage du mot de passe à Rust évite une copie interne supplémentaire.
- Nettoyage ciblé des tampons de lecture, des lots, des candidats accumulés en cas d’erreur, du clair déchiffré et des doublons de restauration. Les erreurs de décodage sont génériques. La revue des appels de journalisation et des chemins modifiés n’a relevé aucune journalisation volontaire de ces valeurs. Pas d’essai de vidage mémoire après plantage. Les allocations des parseurs, IPC, chaîne JavaScript, DOM, outils de débogage et fichiers d’échange ne sont pas effaçables de façon garantie.

## Presse-papiers

Les boutons de copie de l’application utilisent Rust. Aucun droit direct du plugin presse-papiers dans les capacités des WebViews. Les chemins de démonstration utilisent un pont fictif. La sélection manuelle de texte visible et les commandes natives du système restent hors de ce mécanisme.

Le reçu HMAC en mémoire est remplacé après succès uniquement. Une écriture refusée remonte une erreur. Les textes contenant un caractère nul sont refusés pour éviter une troncature. Le contrôle périodique Rust examine le reçu courant chaque seconde. Le réglage conserve 30, 60 ou 120 secondes, ou aucune minuterie. Au verrouillage, le reçu courant est marqué expiré sous le verrou du coffre, puis le nettoyage est tenté hors de ce verrou. Une nouvelle copie ne reprend pas l’échéance précédente. Une indisponibilité temporaire permet un nouvel essai.

| Système | Protection mise en œuvre | Limite |
| --- | --- | --- |
| Windows | Marqueur [ExcludeClipboardContentFromMonitorProcessing](https://learn.microsoft.com/en-us/windows/win32/dataxchg/clipboard-formats) avant publication du texte Unicode dans la même ouverture exclusive. Comparaison du numéro de séquence quand disponible et du reçu, puis effacement sous ouverture exclusive. | L’échec de pose du marqueur interrompt la copie. Le fonctionnement de l’historique et du nuage n’a pas été observé ici. |
| macOS et Linux | Demande d’exclusion via les extensions Apple et Linux d’`arboard` 3.6.1. Comparaison du reçu avant nettoyage. | Indication dépendante du gestionnaire. Une autre application peut intervenir entre lecture et effacement, ou recopier exactement la même valeur. |

Aucun rappel possible des copies déjà conservées par un tiers, l’historique ou un service de synchronisation. Une fin brutale du processus peut empêcher l’effacement.

## Autorisation et permissions

Les 60 commandes enregistrées se répartissent entre 56 pour `main` et quatre pour `desktop-autofill`. Suppression de `importer_navigateur`. Aucun droit de sélection native accordé à la fenêtre secondaire. La confirmation de la sélection d’import demeure une action React associée à un lot choisi nativement. Elle n’apporte pas de preuve indépendante du choix de chaque ligne.

Les dialogues `MessageBoxW`, `NSAlert` et GTK restent séparés de React. Le permis est lié à la session, à la génération de fenêtre, à l’action et à la cible éventuelle. Il est consommé dès la première tentative, avec contrôle d’expiration à 30 secondes et nouvelle validation des réponses sensibles à la sérialisation. Un refus entraîne cinq secondes de pause. Un seul dialogue d’autorisation peut être en attente.

La lecture d’un secret durable, l’export et le partage requièrent une autorisation positive. Le partage lie aussi le serveur normalisé et les options. Les aperçus automatiques TOTP restent limités à six pour une référence par session. Les copies ciblées temporisées sans dialogue sont limitées à la première référence, au plus trois, espacées d’au moins deux secondes. L’absence de minuterie requiert une confirmation pour ces copies. Les tests de politique couvrent refus, erreur, mauvaise opération ou cible, réemploi, expiration, verrouillage, fermeture, demandes concurrentes et répétées. La décision injectée en test n’est pas accessible à JavaScript en production.

## Fichiers modifiés

| Domaine | Chemins |
| --- | --- |
| Dépendances et permissions | `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, `src-tauri/permissions/clave.json` |
| Rust | `src-tauri/src/lib.rs`, `importers.rs`, `store.rs`, `secure_clipboard.rs`, `system_lock.rs`, `native_validation.rs` dans le même dossier |
| Interface | `src/App.jsx`, `src/hooks/useSecretField.js`, `src/components/overlays/BackupDialog.jsx`, `src/components/overlays/ImportPreviewDialog.jsx`, `src/components/vault/EntryDrawer.jsx`, `src/components/vault/entryParts.jsx` |
| Simulation et essais | `src/dev/demoVault.js`, `tests/e2e/features.spec.js`, `tests/e2e/workflows.spec.js` |
| Documentation | `docs/phase-2.3-final-hardening-2026-12-14.md` |

## Tests et résultats

Six nouveaux tests Rust couvrent la lecture native bornée, les erreurs de format sans contenu dans le message, les champs multilignes et vides, la confirmation avec doublons et interruption, une ancienne échéance et la concurrence entre verrouillage et nouvelle copie. Les tests Windows existants ont été étendus. Cinq nouveaux scénarios Playwright couvrent annulation et journal de console, sortie de l’éditeur, code expiré, vidage du champ de sauvegarde et aperçu tardif. Les scénarios qui alimentaient un champ HTML utilisent désormais le bouton d’import et le pont simulé.

| Exécution | Résultat et portée |
| --- | --- |
| `pnpm check` | 166 réussites Rust sur Windows, zéro échec. Les trois essais système exclus par défaut sont comptés séparément ci-dessous. |
| `pnpm test:unit` | 88 réussites JavaScript, zéro échec |
| `python -B tests/test_tauri_static_app.py` | Six réussites, dont la couverture du registre et la séparation des capacités |
| `pnpm web:build` | Réussi. Avertissement de taille de certains modules lors de la compilation Vite. |
| `pnpm test:e2e --workers=3` | 99 scénarios réussis en 3 minutes, zéro échec. Chromium et pont Tauri simulé, thèmes clair et sombre. |
| `git diff --check` | Aucune erreur d’espacement signalée |

Le premier lancement simultané du build et de Playwright a rencontré le verrou Vite avant tout scénario. Les exécutions suivantes ont été séquencées. Les résultats des passages intermédiaires ne s’ajoutent pas aux chiffres du tableau.

### Essais natifs Windows

- **Réussi — `native_validation::windows_ipc`.** Deux WebViews WebView2, répertoire temporaire, serveur local et coffre fictif. Vérification des refus de la fenêtre secondaire, de la consultation ciblée, de l’import avec sélection, de la restauration d’une vraie sauvegarde synthétique, du refus d’un mauvais lot et du rejeu, de l’export refusé malgré une prétendue approbation JavaScript et du verrouillage. Le test prépare les lots depuis des fichiers temporaires Rust sans piloter le sélecteur. Les fenêtres sont cachées et la réponse à l’autorisation est injectée uniquement en test.
- **Réussi — `native_prompt::windows_cancel_is_not_consent`.** Fermeture automatique d’un vrai dialogue Windows de test, sans parent. L’acceptation humaine, l’accessibilité et le parcours complet avec fenêtre parente restent à contrôler.
- **Bloqué — `native_validation::windows_clipboard`.** Échec de `CreateWindowStationW`, accès refusé, erreur système 5. L’échec du processus enfant et celui de son parent correspondent à un seul essai. Aucun appel de lecture ou d’écriture sur le presse-papiers personnel. Les tests injectés de concurrence et d’échec ne prouvent ni le collage réel ni le comportement de l’historique.

### Autres cibles

Vérifications `cargo check --locked --manifest-path src-tauri/Cargo.toml --target <cible>` depuis Windows, sans exécution des applications cibles.

| Cible | Point d’arrêt et environnement nécessaire |
| --- | --- |
| `x86_64-apple-darwin` | `objc2-exception-helper 0.1.1`, compilateur `cc` introuvable. Mac Intel avec outils de ligne de commande Xcode, SDK macOS et cible Rust Intel requis pour le contrôle natif. |
| `aarch64-apple-darwin` | Même erreur. Mac Apple Silicon, outils Xcode, SDK macOS et cible Rust ARM64 pour le contrôle natif. |
| `x86_64-unknown-linux-gnu` | `glib-sys 0.22.11` et `gobject-sys 0.22.9`, `pkg-config` sans configuration de compilation croisée ni sysroot utilisable. Utiliser Linux avec les bibliothèques de développement GLib, GTK 3, WebKitGTK 4.1, AppIndicator, le portail de fichiers et une session graphique. |

### Procédure reproductible

1. Sur un compte système jetable sans coffre personnel, installer les dépendances natives de Tauri et la version de pnpm du projet. Exécuter `pnpm install --frozen-lockfile`, `pnpm test:unit`, `pnpm web:build`, `pnpm check`, puis `pnpm test:e2e --workers=3`. Installer Chromium Playwright si absent. Sur Windows, prévoir WebView2 et le droit de créer une station privée. Pour chacun des trois noms complets ci-dessus, exécuter `cargo test --manifest-path src-tauri/Cargo.toml --lib <nom> -- --ignored --exact` dans un processus séparé.
2. Sur chaque architecture, lancer `pnpm dev` dans ce profil jetable. Créer deux accès fictifs avec note et clé 2FA. Refuser puis accepter une consultation, attendre 30 secondes, changer de fiche, verrouiller pendant une demande et rouvrir. Contrôler que la fenêtre de suggestions reste limitée à son rôle. Sur Linux vérifier X11 et Wayland séparément. Le verrouillage automatique sur événement système reste spécifique à Windows et macOS, le contrôle d’inactivité Rust s’applique aussi sous Linux.
3. Copier deux valeurs, remplacer ensuite le contenu par un texte tiers, vérifier le collage et l’échéance. Répéter avec le délai désactivé puis verrouiller. Contrôler l’historique avec des chaînes factices et documenter le gestionnaire utilisé. Ne jamais contourner un refus d’isolation sur un poste personnel.
4. Sélectionner des exports fictifs CSV, TSV, JSON et XML, annuler, désélectionner une ligne et confirmer. Contrôler les espaces et les doublons après réouverture. Refuser puis autoriser un export, restaurer dans un second profil jetable. Vérifier la récupération sans mot de passe maître avec le kit de test, ainsi que l’autoremplissage. Consigner versions, architecture et résultats sans captures de secrets.

## Kit de secours et cryptographie

Aucune modification du kit, de la génération de clé de récupération, des paramètres Argon2id, d’AES-256-GCM, du format scellé v4 ni des migrations. Aucune rotation. Les tests Rust confirment la réinitialisation sans l’ancien mot de passe et la validité persistante de la clé, la conservation de la récupération et de la biométrie pendant la migration historique, le rejet de fichiers provenant de coffres distincts et la lecture des anciennes sauvegardes. Le test JavaScript du PDF vérifie la présence de la clé synthétique. Le parcours de création, la récupération, l’absence de kit et la régénération sont couverts avec le pont simulé. Aucun identifiant de secours réel utilisé ou remplacé.

## Appréciation finale

La réduction la plus importante concerne l’exposition en masse des fichiers d’import. Une WebView compromise peut toujours voir les métadonnées, les saisies, les secrets explicitement affichés, les codes autorisés et le lien de partage. Elle peut aussi influencer les sélections et le mot de passe choisi pour un export autorisé. L’autorisation utilisateur ne protège pas contre un poste déjà compromis. Le presse-papiers reste un canal partagé.

La validation disponible établit la séparation des commandes et plusieurs transitions de session sur Windows. Elle laisse ouverts le sélecteur en situation réelle, la validation positive des dialogues, les gestionnaires de presse-papiers et les essais sur Mac et Linux. Ces limites empêchent de conclure à une validation native complète avant diffusion.
