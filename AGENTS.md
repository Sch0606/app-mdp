# AGENTS.md — Clave

Consignes pour les agents de code (Claude Code, Codex, Cursor…) qui créent, lisent ou
modifient des fichiers de ce dépôt. À lire en entier avant la première modification.

Clave est un gestionnaire de mots de passe local : application de bureau **Tauri 2**
(Rust) avec une interface **React 19** (Vite, CSS pur), une extension navigateur, un
site vitrine et un serveur de partage chiffré. Toute l'interface et tous les messages
sont **en français**.

## Commandes

Gestionnaire de paquets : **pnpm** (version fixée par `packageManager` dans
`package.json`). N'utilisez ni `npm install` ni `yarn` : ils recréeraient un autre
fichier de verrouillage.

| Besoin | Commande |
|--------|----------|
| Installer | `pnpm install` |
| Application de bureau (dev) | `pnpm dev` |
| Interface seule dans un navigateur, avec données de démo | `pnpm web:dev` puis ouvrir `/?demo` (ou `/?demo=locked`, `/?demo=nouveau` pour le premier lancement) |
| Parcours du premier lancement, dans le navigateur | `pnpm demo:nouveau` |
| Tests unitaires JS | `pnpm test:unit` |
| Tests de bout en bout (Playwright) | `pnpm test:e2e` |
| Tests Rust | `pnpm check` |
| Build de l'interface | `pnpm web:build` |
| Importer un composant React Bits | `pnpm ui:add <Nom>` (voir plus bas) |

Avant de rendre la main : `pnpm test:unit`, `pnpm web:build` et `pnpm test:e2e` si
l'interface a changé ; `pnpm check` si `src-tauri/` a changé.

## Carte du dépôt

```
src/                         interface React (Vite, racine = src/)
  App.jsx                    orchestration : état global, actions, minuteries
  main.jsx                   point d'entrée ; charge le pont de démo en dev seulement
  style.css                  système de design : jetons (couleurs, arrondis, ombres) et écrans
  ui.css                     accorde les composants React Bits / libraries.dev aux jetons
  components/
    ui/                      COUCHE D'INTERFACE PARTAGÉE (voir « Composants »)
      index.js               seul point d'import pour les écrans
      Switch.jsx, Segmented.jsx, Select.jsx, Slider.jsx, Card.jsx,
      HoldToConfirm.jsx, CountUp.jsx, AuroraBackdrop.jsx, Beam.jsx
      reactbits/<Nom>/       copies des composants React Bits (code tiers adapté)
    auth/                    lancement, verrouillage, biométrie
    vault/                   coffre : liste, tiroir d'édition, santé, historique, corbeille
    overlays/                dialogues, menus, palette de commandes, notifications
    settings/                paramètres
  hooks/                     hooks partagés (useThemeMode…)
  lib/                       logique sans interface : tauri.js (pont IPC), sécurité, raccourcis
  state/                     réducteur du coffre
  motion/                    préréglages d'animation (motion/react)
  dev/demoTauri.js           pont Tauri simulé, jamais inclus en production
src-tauri/                   backend Rust (commandes Tauri, chiffrement, stockage)
  src/lib.rs                 démarrage et commandes
  src/store.rs               coffre chiffré : format, migrations, opérations
  tauri.conf.json            configuration de l'application et de la CSP
tests/e2e/                   Playwright, avec un pont Tauri simulé par fichier
tests/unit/                  node --test
browser-extension/           extension Chrome/Edge (JS sans build)
share-server/, cloudflare-worker/   serveurs de partage (Node / Workers)
website/                     site vitrine statique
docs/                        audits et revues d'architecture
tools/                       scripts de maintenance
```

## Règles de gestion des fichiers

1. **Lire avant d'écrire.** Ouvrez un fichier avant de le modifier, et relisez-le s'il
   a pu changer depuis (autre agent, formatage, utilisateur).
2. **Modifier sur place, par petites touches.** Préférez une modification ciblée à une
   réécriture complète. Ne réécrivez un fichier entier que si vous l'avez lu en entier.
3. **Un fichier, une responsabilité.** Un composant par fichier `PascalCase.jsx`, dans le
   dossier de son domaine (`auth/`, `vault/`, `overlays/`, `settings/`). Un nouveau
   domaine reçoit son propre dossier. La logique sans JSX va dans `lib/` ou `hooks/`.
4. **Nommage.** Composants et dossiers de composants en `PascalCase`, modules JS en
   `camelCase.js`, classes CSS en `kebab-case`, modules Rust en `snake_case.rs`.
5. **Ne jamais écrire dans** : `node_modules/`, `dist/`, `src-tauri/target/`,
   `src-tauri/gen/`, `test-results/`, `pnpm-lock.yaml` (sauf via `pnpm add/remove`).
6. **Ne jamais lire, copier ni versionner les secrets ou données de coffre** :
   `secret.key`, `passwords.json`, `*.key`, `*.clave`, `*.clave-backup`, `.env*`,
   `kit-de-secours*.pdf`. Ils sont ignorés par git ; ne les ajoutez pas avec `git add -f`.
7. **Supprimer prudemment.** Avant de supprimer un fichier, cherchez ses imports
   (`grep -r "NomDuFichier" src`) ; supprimez les imports dans le même changement.
8. **Fins de ligne.** Écrivez en LF ; la conversion pour Windows est laissée à git (`core.autocrlf`).
9. **Fichiers temporaires** hors du dépôt (dossier temporaire du système).

## Composants d'interface

L'interface s'appuie sur **[React Bits](https://reactbits.dev)** et
**[libraries.dev](https://libraries.dev)**. Ne remplacez pas un de ces composants par
une version maison : adaptez-le.

- **Les écrans importent uniquement depuis `components/ui/index.js`**, jamais depuis
  `components/ui/reactbits/…` ni `border-beam` directement.
- Chaque composant tiers a un **adaptateur** dans `components/ui/` qui fixe ses couleurs
  sur les jetons (`var(--accent)`, `var(--surface)`…), ses dimensions et ses textes
  français. Les écrans ne passent jamais de couleur en dur.
- Pour ajouter un composant React Bits :
  1. `pnpm ui:add <Nom>` (variante JS + CSS ; `--dry-run` pour voir ce qui sera écrit) ;
  2. installer les dépendances signalées (`pnpm add …`) et remplacer `@hugeicons/*`
     par une icône de `components/ui/icons.js` (Reicon, poids Filled), l'unique jeu d'icônes du projet ;
  3. créer `components/ui/<Nom>.jsx` et l'exporter depuis `index.js` ;
  4. accorder ses classes dans `ui.css` (sélecteur à deux classes, car la CSS du
     composant est chargée après `ui.css`).
- Les modifications dans `reactbits/<Nom>/` restent minimales et sont signalées par un
  commentaire `// Adaptation Clave : …` pour pouvoir les reporter après une mise à jour.
- **Pas de fenêtre modale.** Une tâche (renommer, sauvegarder, partager…) passe par
  `overlays/Dialog.jsx`, qui l'affiche dans le point d'ancrage `#task-slot` de l'écran
  courant (fiche de droite du coffre, haut des paramètres). Un accès se consulte et
  s'édite dans la fiche de droite (`vault/EntryDetail.jsx`, `vault/EntryDrawer.jsx`).
- Animations : `motion/react` (pas `framer-motion`). Respectez
  `prefers-reduced-motion` : les adaptateurs coupent déjà les animations décoratives.

## Système de design

- Jetons dans `style.css` (`:root` / `[data-theme="dark"]`). Aucune couleur, ombre ou
  arrondi en dur dans un composant : ajoutez un jeton si besoin.
- **Arrondis** : `--r-xs` 6 (puces), `--r-sm` 9 (boutons d'icône), `--r-md` 12 (champs,
  boutons), `--r-lg` 16 (cartes), `--r-xl` 22 (panneaux, dialogues), `--r-2xl` 28,
  `--r-pill`. Un élément imbriqué prend l'arrondi de son conteneur moins le retrait.
- Thème sombre par défaut ; tout changement se vérifie dans les deux thèmes
  (`/?demo`, puis Paramètres › Interface › Mode sombre).
- Textes : français, phrases courtes, tutoiement exclu, apostrophe typographique (’).

## Backend (src-tauri)

- Une commande Tauri par action, nommée en français (`ajouter`, `charger_corbeille`…),
  enregistrée dans `generate_handler!` de `lib.rs`.
- Les messages d'erreur renvoyés à l'interface sont en français et compréhensibles par
  un non-spécialiste.
- Pas d'appel réseau en tenant le verrou du coffre ; travail bloquant dans
  `spawn_blocking`. Toute URL externe passe par `safe_fetch`.
- Ne changez jamais le format du coffre sans migration et test de migration
  (`store.rs`). Ne journalisez jamais un secret.
- Améliorations prévues : voir `docs/architecture-backend.md`.

## Tests

- Les tests e2e ciblent rôles et noms accessibles (`getByRole`) ou les `id` stables
  (`#new-access`, `#toggle-dark-mode`…). Gardez ces `id` quand vous refondez un écran.
- Chaque fichier e2e installe son propre pont Tauri simulé (`page.addInitScript`) :
  une nouvelle commande Rust appelée par l'interface doit y être ajoutée.
- Une correction de bogue s'accompagne d'un test qui échouait avant.

## Notes de version

- À chaque mise à jour, comparer les changements avec la dernière version publiée
  et rédiger les nouveautés en français dans `docs/releases/<version>.md`.
  Décrire les changements visibles, les corrections et les actions utiles à l’utilisateur.
- Lors d’une publication demandée, reprendre ce texte dans la description de la
  release GitHub dès sa création (`gh release create --notes-file …`). Clave l’embarque
  pour l’afficher au premier déverrouillage après la mise à jour et dans Paramètres › À propos.
- Vérifier que les notes correspondent à la version publiée et que `latest.json`
  contient les mises à jour signées de Windows et macOS.
- Pendant la compilation, `release.yml` passe la version en préversion, puis la rend
  « latest » une fois `latest.json` contrôlé. Si le workflow échoue, elle reste en
  préversion : corriger et relancer, ne pas la promouvoir à la main.

## Git

- Messages de commit en français, au format `type(portée): résumé`
  (`feat`, `fix`, `chore`, `test`, `docs`, `refactor`).
- Ne poussez pas et n'ouvrez pas de pull request sans qu'on vous le demande.
