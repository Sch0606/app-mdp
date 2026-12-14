# Audit fonctionnel de Clave — 14 décembre 2026

Version auditée : 0.3.7 (arbre de travail non commité, branche `main`).
Données : exclusivement synthétiques (comptes `@exemple.test`, clés fictives). Aucun coffre réel
ouvert, lu ni modifié ; aucune publication, aucun commit, aucune release.

## Méthode et limites de l’environnement

- Le dossier `%APPDATA%\com.clave.desktop` contient un coffre réel. L’application de bureau
  (`pnpm dev`) partage cet identifiant : **elle n’a pas été lancée**. Les parcours d’interface ont été
  joués dans l’interface React servie par Vite, avec un pont Tauri simulé et persistant
  (localStorage), qui reproduit les commandes du backend et permet d’injecter des erreurs.
- Le backend Rust a été vérifié par sa suite de tests (dossiers temporaires).
- L’extension Chrome a été chargée **réellement** dans Chromium, face à un faux service local
  qui implémente le protocole v2 (HMAC, HKDF, AES-GCM) sur `127.0.0.1:32191` (port libre,
  application réelle arrêtée).

## Résultats chiffrés

| Suite | Réussis | Échoués | Ignorés |
|---|---|---|---|
| Tests unitaires JS (`pnpm test:unit`) | 94 | 0 | 0 |
| Tests Rust (`pnpm check`) | 183 | 0 | 4 (natifs interactifs) |
| E2e Playwright du dépôt (`pnpm test:e2e`) | 109 | 0 | 0 |
| Scénarios d’audit exploratoires (hors dépôt) | 40 | 0 | — |
| Extension réelle dans Chromium (hors dépôt) | 7 | 0 | — |
| Build (`pnpm web:build`) | OK | — | — |

Avant corrections : unitaires 88/88, e2e 103/103, Rust 183/183. Sur le code d’origine, 10 scénarios
d’audit échouaient pour une anomalie réelle. D’autres échecs venaient du script d’audit lui-même
(sélecteurs, attente du chargement, forme d’une réponse simulée) : corrigés dans le script sans
changer les attentes. La 11e anomalie (message hors connexion) a été relevée dans le texte affiché
par un scénario qui, lui, passait.
Tests ajoutés : 6 unitaires (dont 3 vus en échec avant correction ; les 2 autres tests de
`updates.test.js` fixent le comportement conservé, le 3e couvre l’erreur réseau) et 6 e2e (non
rejoués sur l’ancien code, mais leurs scénarios équivalents de l’audit échouaient).

## Fonctionnalités testées

- **Authentification** : mot de passe faux puis juste, champ vidé après échec, création du coffre
  (refus < 8 caractères et d’espaces seuls), présentation du kit à la création.
- **Récupération** : clé trop courte, confirmation différente, clé fausse, clé juste.
- **Sessions** : verrouillage automatique après 1 min (horloge simulée), événement système,
  raccourci clavier, verrouillage depuis les paramètres.
- **Coffre** : ajout (caractères spéciaux, HTML, espaces, adresse sans schéma, étiquettes
  dupliquées), modification sans toucher au mot de passe ni aux notes, persistance après
  rechargement, erreur d’enregistrement (formulaire conservé), suppression → corbeille →
  restauration, suppression définitive, vidage par appui maintenu, historique et restauration,
  favoris, filtres, recherche (caractères spéciaux), menu contextuel (copie identifiant / mot de passe).
- **Catégories** : nom vide, doublon, espaces, renommage vers un nom existant ou vide,
  suppression de la dernière catégorie.
- **TOTP** : affichage et copie du code.
- **Palette Ctrl+K** : depuis l’onglet Santé, depuis les paramètres, ouverture du site.
- **Paramètres** : délais, cadenas, thèmes, verrouillage système, protection d’écran,
  persistance après rechargement, raccourci, changement de mot de passe maître (erreurs).
- **Sauvegarde** : export (mot de passe trop court, nom de fichier), import (mauvais mot de passe,
  succès), import navigateur (sélection partielle, fichier vide, annulation).
- **Kit de secours** : création, vérification, activation (verrouille) ; PDF généré avec une clé
  fictive et rendu visuellement (lisible, une page).
- **Partage** : création du lien, erreur serveur.
- **Remplissage** : copie et renouvellement du code de liaison.
- **Mises à jour** : aucune, erreur réseau, version disponible, installation puis redémarrage ;
  manifeste publié consulté (voir plus bas).
- **Extension** : code invalide, faux service qui ne prouve pas connaître le code (refusé),
  appairage, suggestion au clic et remplissage, aucun compte pour un autre site, coffre
  verrouillé (aucun identifiant transmis), proposition d’enregistrement puis enregistrement.
- **Thèmes** : captures du coffre, de la santé, des paramètres, du verrouillage et d’une fenêtre
  étroite en clair et en sombre.

## Anomalies détectées et corrigées

| # | Anomalie | Correction | Test |
|---|---|---|---|
| 1 | Restaurer depuis la corbeille ou l’historique, supprimer définitivement ou vider la corbeille : en cas d’erreur, aucun message, rejet de promesse non géré. | `try/catch` et message dans `App.jsx`. | e2e |
| 2 | Toute erreur d’un réglage (protection d’écran, extension…) remplaçait le texte « Mises à jour » d’À propos. | Statut modifié seulement pour les actions de mise à jour. | e2e |
| 3 | Ctrl+K depuis les paramètres puis Entrée : l’éditeur ne s’ouvrait pas (resté sur les paramètres). | Retour au coffre avant l’ouverture de l’éditeur. | e2e |
| 4 | Ctrl+O dans la palette utilisait `window.open` au lieu du navigateur du système (incohérent avec la fiche). | `tauri.openUrl`, `window.open` en repli seulement. | e2e |
| 5 | Le raccourci de verrouillage acceptait une touche seule (« A », Entrée) : taper « a » dans la recherche verrouillait le coffre. | `isValidLockHotkey` : Ctrl, Alt ou ⌘ requis (sauf F1–F24). Un ancien raccourci invalide déjà enregistré est ignoré. | unitaire + e2e |
| 6 | Échap était enregistré comme raccourci au lieu d’annuler. | Échap annule la capture. | e2e |
| 7 | Pendant la capture d’un nouveau raccourci, l’ancien verrouillait le coffre ; quitter les paramètres laissait la capture active (frappe suivante avalée). | Capture en phase de capture avec arrêt de propagation, arrêtée en quittant les paramètres ou au verrouillage. | e2e |
| 8 | Recherche à plusieurs mots : « banque alice » ne trouvait rien (les mots devaient se suivre exactement). | Chaque mot doit apparaître, dans n’importe quel ordre. | unitaire |
| 9 | Filtre « Récents » : un accès consulté n’y apparaissait qu’après rechargement du coffre. | Action `mark-accessed` du réducteur après `marquer_consulte`. | unitaire + e2e |
| 10 | Le renommage d’une catégorie n’était pas limité (60 caractères à la création). | `maxLength={60}` sur le champ de renommage. | audit |
| 11 | Hors connexion, « Rechercher une mise à jour » affichait « Aucune mise à jour publiée » (l’URL contient `latest.json`). | `src/lib/updates.js` : erreur réseau reconnue d’abord, message « serveur injoignable ». | unitaire |

Fichiers modifiés : `src/App.jsx`, `src/lib/hotkeys.js`, `src/lib/security.js`,
`src/state/vaultReducer.js`, nouveau `src/lib/updates.js` ; tests `tests/unit/hotkeys.test.js`,
`security.test.js`, `vaultReducer.test.js`, nouveau `updates.test.js`,
`tests/e2e/workflows.spec.js`. Aucun changement Rust, cryptographique ni de format de coffre.

## Problèmes encore présents (non corrigés)

À décider ou de faible gravité :

1. **Backend : `ajouter_categorie` ne valide rien** (nom vide, espaces, longueur) et
   `renommer_categorie` ne retire pas les espaces. Seule l’interface protège. Correction simple
   dans `store.rs`, mais elle touche le backend : laissée à votre décision.
2. **`marquer_consulte` se fie à l’index seul** (pas de `reference`), contrairement aux autres
   commandes : après un changement concurrent (enregistrement depuis l’extension), la date peut
   aller à un autre accès. Sans gravité pour les données, mais incohérent.
3. **Chaque sélection d’un accès réécrit tout le coffre chiffré** (`mark_accessed` → `save_state`).
   Coût disque inutile sur un gros coffre ; choix d’architecture.
4. **Liens d’aide de l’import** (`<a target="_blank">` dans Paramètres › Sauvegarde) : non
   vérifiés dans la WebView Tauri ; le reste de l’application passe par l’ouverture système.
5. **Échap ne ferme pas l’éditeur d’accès** (les dialogues le font). Choix d’ergonomie possible.
6. **Textes techniques** visibles par l’utilisateur : « format v5 », « confirmation native »,
   « Kit actif indiqué par le coffre · <numéro> » sur l’écran de verrouillage.
7. **Suggestion de l’extension** : au clic dans le champ e-mail, la fiche s’affiche sous le champ
   mot de passe (capture `ext-sheet.png`). Fonctionnel, à vérifier sur de vrais formulaires.
8. **Kit PDF** : le texte accentué n’est pas extractible correctement (pas de table ToUnicode) ;
   rendu et impression corrects, clé ASCII copiable.
9. **Release** : le tag local `v0.3.7` existe, mais le `latest.json` publié annonce 0.3.6 (la 0.3.7
   n’est pas publiée). Prévoir la publication avant d’annoncer la prochaine version.
10. **Build** : deux blocs > 500 ko (`passwordStrength` ≈ 1,1 Mo, dictionnaires zxcvbn), chargés à
    la demande ; avertissement Vite seulement.

## Impossible à tester dans cet environnement

- Application de bureau réelle (Tauri/WebView2) : non lancée pour protéger le coffre réel. Donc
  non vérifiés en conditions réelles : persistance disque après fermeture/réouverture de l’app,
  Windows Hello, verrouillage sur Win+L et veille, protection contre les captures, presse-papiers
  natif et son effacement, fenêtre de suggestions de l’autofill desktop (seule l’interface est
  couverte par les e2e), boîte de dialogue native de vérification du kit, sélecteurs de fichiers
  natifs (import/export), téléchargement et installation d’une mise à jour signée.
- Tests Rust natifs ignorés (4) : Windows Hello, presse-papiers, IPC WebView2, dialogue natif.
- macOS (biométrie Touch ID, Accessibilité, menus) : pas de machine macOS.
- Serveur de partage officiel (Cloudflare) : non contacté ; couvert par les tests unitaires.

Recommandation : rejouer les points ci-dessus avec l’application de bureau sur un profil de test
séparé (identifiant Tauri distinct ou compte Windows de test), avant la release.
