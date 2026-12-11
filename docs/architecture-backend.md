# Revue d'architecture du backend — 11 décembre 2026

Périmètre : `src-tauri/src` (8 200 lignes, 46 commandes enregistrées), et la frontière avec le
frontend React. Complète l'[audit de sécurité du 10 décembre](audit-2026-12-10.md), qui
reste la référence pour les risques de sécurité : ce document traite de structure, de
fiabilité et de maintenabilité.

## Synthèse

| # | Priorité | Sujet | Effort |
|---|----------|-------|--------|
| 1 | **Haute** | Entrées adressées par position (`categorie`, `index`) alors que deux écrivains modifient le coffre | Moyen |
| 2 | **Haute** | `lib.rs` (1 700 lignes) mélange commandes, biométrie, favicons, menus et démarrage | Moyen |
| 3 | Moyenne | Erreurs converties en `String` dans chaque commande (33 `map_err` identiques rien que pour le verrou) | Faible |
| 4 | Moyenne | Commandes à 9–11 arguments positionnels (`ajouter`, `modifier`) | Faible |
| 5 | Moyenne | Chaque commande relit et déchiffre tout le fichier ; chaque écriture le réécrit | Moyen |
| 6 | Moyenne | Le coffre déchiffré entier transite vers la WebView à chaque `charger` | Élevé |
| 7 | Faible | `App.jsx` (1 100 lignes, 27 `useState`) porte toute l'orchestration côté client | Moyen |
| 8 | Faible | Contrat IPC non typé ni testé entre Rust et JS | Faible |

---

## 1. Identité positionnelle des entrées (Haute)

**Constat.** Toutes les commandes ciblent une entrée par `(categorie, index)` :
`modifier`, `supprimer_acces`, `definir_favori`, `marquer_consulte`, `partager_acces`,
`fusionner_doublons`… L'index vient de la dernière liste que l'interface a reçue.

Or le coffre a **deux écrivains** : l'interface et le serveur d'autoremplissage
(`autofill.rs:584`, `:610`, `:1412`), qui ajoute ou modifie des entrées quand
l'extension enregistre un mot de passe. Il émet ensuite `vault-changed`, mais entre
l'écriture et le rechargement de l'interface, un index peut désigner une autre entrée.

**Scénario.** L'utilisateur ouvre l'entrée n° 3 de « Perso ». L'extension supprime ou
insère une entrée avant elle. L'utilisateur enregistre : `modifier("Perso", 3, …)`
écrase **une autre entrée**. Même risque pour `supprimer_acces` et la corbeille.
`reindex_history_after_removal` (`store.rs:245`) montre que le problème est déjà
contourné pour l'historique.

**Proposition.**
- Ajouter `id: String` (UUID v4 ou 128 bits aléatoires en base32) à `PasswordEntry`,
  généré à la création et lors de la migration du coffre (une version de format en plus).
- Remplacer `index: usize` par `id: String` dans toutes les commandes ; le magasin
  cherche l'entrée par identifiant et renvoie `EntryNotFound` si elle a disparu.
- Ajouter un numéro de révision à l'entrée (`updated_at` suffit) : `modifier` refuse si
  la révision reçue n'est plus la courante (verrou optimiste) et l'interface propose de
  recharger.
- Historique et corbeille référencent l'`id`, ce qui supprime la réindexation.

## 2. Découpage de `lib.rs` (Haute)

**Constat.** `lib.rs` contient 50 fonctions de commande (variantes par plateforme comprises), la garde anti-force brute, la biométrie
(deux variantes par plateforme), la résolution d'icônes (analyse HTML, cache,
détection de type d'image), le menu, le plateau système et le démarrage.

**Proposition.** Garder `lib.rs` pour le seul démarrage et répartir :

```
src-tauri/src/
  lib.rs                 démarrage, plugins, enregistrement des commandes
  error.rs               AppError (voir n° 3)
  state.rs               AppState, accès au magasin (`with_store`)
  commands/
    auth.rs              setup, unlock, lock, récupération, mot de passe maître
    biometry.rs          statut, activation, déverrouillage
    vault.rs             charger, ajouter, modifier, supprimer, favoris, catégories
    activity.rs          historique et corbeille
    transfer.rs          import, export, import navigateur
    security.rs          fuites, 2FA, TOTP, URL de changement de mot de passe
    sharing.rs           partager_acces
    system.rs            verrouillage système, protection d'écran, autoremplissage
  icons/                 résolution et cache des favicons (sorti de lib.rs)
  store/                 store.rs découpé : crypto, format, migrations, opérations
```

Chaque module expose ses commandes ; `generate_handler!` les liste par module.

## 3. Erreurs typées (Moyenne)

**Constat.** Chaque commande répète
`.lock().map_err(|_| "Le coffre est indisponible.".to_string())?…map_err(|e| e.to_string())`.
Le frontend ne reçoit que du texte : il reconnaît des cas en testant des expressions
régulières sur les messages (`App.jsx:updateErrorMessage`, `tauri.js:isNativeCancelError`).

**Proposition.**

```rust
#[derive(Debug, thiserror::Error, serde::Serialize)]
#[serde(tag = "code", content = "detail", rename_all = "snake_case")]
pub enum AppError {
    #[error("Le coffre est verrouillé.")] Locked,
    #[error("Mot de passe maître incorrect.")] WrongPassword { retry_in_secs: u64 },
    #[error("Accès introuvable.")] EntryNotFound,
    #[error("L’accès a changé entre-temps.")] Conflict,
    #[error("{0}")] Store(#[from] StoreError),
    // …
}

fn with_store<T>(state: &AppState, f: impl FnOnce(&mut PasswordStore) -> Result<T, StoreError>) -> Result<T, AppError>
```

Le frontend lit `error.code` au lieu d'analyser le texte, et les messages restent en
français côté Rust. Corriger au passage les messages sans accents de `StoreError`
(« Cle de chiffrement invalide », « Mot de passe maitre… »).

## 4. Arguments de commande structurés (Moyenne)

`ajouter` et `modifier` prennent 9 et 10 chaînes positionnelles. Un oubli d'argument
côté JS passe inaperçu jusqu'à l'exécution. Prendre un `EntryInput` désérialisé
(`#[serde(deny_unknown_fields)]`), validé une seule fois (longueurs, URL, TOTP) avant
d'atteindre le magasin.

## 5. Lecture et écriture du coffre (Moyenne)

**Constat.** `load()` relit le fichier, le déchiffre et le désérialise à chaque appel ;
`save()` relit tout l'état puis le réécrit. Une modification déclenche ainsi deux
déchiffrements et un chiffrement, plus un `charger` du frontend. C'est négligeable à
100 entrées, sensible à plusieurs milliers.

**Proposition.** Garder l'état déchiffré en mémoire dans `PasswordStore` tant que le
coffre est ouvert (il l'est déjà côté WebView), l'effacer au verrouillage avec
`zeroize` (point 8 de l'audit), et n'écrire sur disque qu'après une mutation réussie.
Le fichier reste la source de vérité au déverrouillage ; un horodatage de fichier
détecte une modification externe.

## 6. Coffre complet envoyé à la WebView (Moyenne, effort élevé)

`charger` renvoie toutes les entrées, mots de passe et secrets TOTP compris. La liste
n'a besoin que des métadonnées. Proposition : `charger` renvoie des résumés sans `mdp`
ni `totp_secret` ; une commande `reveler(id, champ)` donne la valeur à la demande (copie,
affichage, édition), et le presse-papiers passe par Rust. Cela réduit la surface en cas
de XSS dans la WebView. Ce chantier touche toute l'interface : à planifier après le n° 1.

## 7. Orchestration côté client (Faible)

`App.jsx` gère 27 états, les minuteries de verrouillage, le presse-papiers, les mises à
jour et une fonction d'action de 250 lignes. Proposition : extraire des hooks
(`useAutoLock`, `useClipboardTimer`, `useUpdater`, `useVault`) et une couche
`src/lib/api.js` typée qui enveloppe chaque commande Tauri (voir n° 8).

## 8. Contrat IPC (Faible)

Les noms de commandes et d'arguments sont des chaînes libres côté JS. Proposition :
générer les liaisons TypeScript depuis Rust avec `tauri-specta`, ou à défaut tenir un
module `api.js` unique couvert par un test qui compare sa liste à `generate_handler!`.

---

## Ordre conseillé

1. n° 3 et n° 4 (petits, sans risque, simplifient la suite) ;
2. n° 2 (déplacement de code, à faire d'un bloc) ;
3. n° 1 (migration du format, avec tests de migration) ;
4. n° 5, puis n° 6.
