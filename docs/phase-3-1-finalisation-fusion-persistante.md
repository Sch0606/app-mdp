# Clave Cloud — Phase 3.1 · Fusion locale et persistance

**25 décembre 2026 · Clôture suspendue.** La fusion est appelée par le parcours d’édition du coffre. Une résolution validée est enregistrée. Un conflit non résolu reste limité à la session. Cette dernière condition interdit de passer à la [phase 3.2](phase-3-2-identite-et-autorisation-appareils.md).

## 1. Constat initial

L’[audit de préparation](audit-preparation-phase-3-synchronisation.md) et le [rapport initial](phase-3-1-identifiants-conflits-hors-ligne.md) ont été relus intégralement puis confrontés à l’arbre de travail, y compris les fichiers non suivis.

| Vérification dans le code avant intervention | Conséquence |
| --- | --- |
| [Magasin](../src-tauri/src/store.rs), [vue IPC](../src-tauri/src/vault_view.rs) et [réducteur](../src/state/vaultReducer.js) | Les filiations, le pseudonyme de session, les références authentifiées et le suivi de la sélection existaient. Ils sont conservés. Une ancienne copie réécrite indépendamment peut toujours avoir une filiation différente. |
| [Commande modifier](../src-tauri/src/lib.rs) et [extension](../src-tauri/src/autofill.rs) | Le contrôle de cible rejetait le formulaire après une autre écriture, même pour deux propriétés indépendantes. L’extension enregistrait déjà la version précédente dans l’historique via `update_password`. |
| [Moteur hors ligne](../src-tauri/src/store/offline.rs) | Le module entier dépendait de `cfg(test)`. Deux vrais magasins synthétiques pouvaient être rouverts dans les tests, tandis que leurs répliques de fusion restaient en mémoire. |
| [État chiffré](../src-tauri/src/store.rs#L158) et [rotation](../src-tauri/src/store/rotation.rs) | Les formats v4 et v5 sérialisent le même `VaultState`. Aucun emplacement destiné aux branches concurrentes, à leurs dépendances ou aux décisions. |

## 2. Parcours utilisable dans Clave

1. Un formulaire est ouvert sur une entrée. L’extension peut actualiser son mot de passe pendant la saisie. L’événement local `vault-changed` recharge la liste. [App.jsx](../src/App.jsx) conserve la référence d’origine du brouillon et fournit celle du dernier affichage uniquement pour la même identité à la même position.
2. Sous le verrou du magasin, [edit_selected](../src-tauri/src/store/edit.rs) vérifie la référence actuelle et travaille sur une seule lecture du document. Si une actualisation est signalée, il exige une filiation active unique. Le dernier enregistrement de cette filiation doit être une modification de la même fiche, dans la même catégorie et à la même position. Sa copie antérieure doit authentifier la référence d’origine avec la clé de la session en cours.
3. [EntryMerge](../src-tauri/src/store/offline/entry.rs) projette l’ancêtre, la fiche actuelle et le brouillon dans le moteur existant. Les secrets omis par le formulaire reprennent leur valeur de départ. Le moteur compare les chemins, applique les deux branches et vérifie les liens avant de reconstruire la fiche. Un changement du mot de passe côté extension et de l’e-mail côté formulaire conserve les deux.
4. Si un champ diverge, le magasin refuse toute publication partielle. Seuls des libellés fixes sont renvoyés dans l’erreur IPC. [La fiche](../src/components/vault/EntryConflictReview.jsx) demande un choix explicite par champ, sans présélection ni recopie des secrets du coffre. La seconde soumission revérifie les références et l’ensemble des choix. Une nouvelle modification invalide un arbitrage périmé.
5. Le résultat accepté passe par `save_edit`, l’historique ordinaire et le scellement existant. Un contenu identique évite une nouvelle date, une écriture et une ligne d’historique. Une ancienne référence périmée est rejetée. Les consultations, la date de création et le favori en place sont préservés.

**Limites de l’intégration.** Ce parcours exige une base immédiate vérifiable. En cas de déplacement, de suppression, d’historique insuffisant ou de référence étrangère, il refuse l’écriture. Une modification concurrente du site, une modification du site dans le brouillon à rapprocher ou la disparition d’une étiquette de départ empêchent la fusion automatique. Les autres actions conservent leurs contrôles. L’import d’une sauvegarde ne prouve pas l’existence d’un ancêtre commun.

Les numéros de branches et les identifiants de liens de cette comparaison sont temporaires. Le service Rust traite aussi la suppression explicite. L’échange de journaux entre plusieurs acteurs, les suppressions indépendantes, les structures personnalisées, les créations concurrentes, le désordre et le rejeu sont exercés sur données fictives. Les catalogues réels restent nommés par leur texte. Les champs personnalisés n’existent pas dans `PasswordEntry`. Il n’y a ni réplication interappareils, ni file durable, ni gestion transactionnelle des catalogues et suppressions groupées.

## 3. Ce que retrouve une nouvelle instance

| Moment de la fermeture | État récupérable |
| --- | --- |
| Après une fusion acceptée | La fiche résultante est relue depuis les magasins v4 et v5. |
| Après arbitrage validé | Le résultat choisi est relu dans un nouveau magasin v4. L’historique ordinaire contient la version précédant l’écriture. Il n’existe pas de reçu causal durable de la décision. |
| Avant arbitrage | Le fichier reste inchangé. La version déjà enregistrée subsiste. La proposition du formulaire et les choix en cours disparaissent à la fermeture de la fiche, au verrouillage ou à l’arrêt. |

Les essais de réouverture détruisent l’instance puis en créent une autre sur les mêmes fichiers temporaires. Aucun essai de relance physique de la WebView avec un conflit ouvert. Les écritures ordinaires utilisent le fichier temporaire voisin, sa synchronisation et son remplacement. La relecture authentifiée de `verified_replace` concerne les chemins de rotation et de restauration. Les essais de panne existants sur le kit ne démontrent aucune reprise de conflit interrompu.

## 4. Décision de stockage requise

L’historique expose des opérations restaurables et peut être purgé avec les versions supprimées. Les indices sont recalés et les éléments de corbeille expirent après 30 jours. Encoder des conflits dans une action, dans des notes ou dans de fausses fiches introduirait un nouveau format implicite. Cela risquerait de les rendre restaurables, exportables ou utilisables pour le remplissage et de perdre leurs liens causaux. Le cache des fuites est facultatif et possède sa propre finalité. Aucun de ces supports n’a été détourné.

**Recommandation soumise à accord.** Versionner le document local pour publier dans le même remplacement chiffré les fiches et les données de fusion nécessaires. Conserver les identifiants stables, compteurs, dépendances, opérations en attente, suppressions, variantes non résolues et décisions. Limiter la conservation des anciens secrets et définir les conditions de purge. Les références temporaires de la WebView ne peuvent pas servir d’identifiants persistants.

- **Coffres existants.** Prévoir une migration contrôlée depuis v4 et v5, avec lecture de l’ancien état, écriture provisoire, réouverture authentifiée, comparaison avant remplacement et reprise après interruption. Empêcher les anciennes versions de réécrire un document enrichi en perdant les champs inconnus. Un simple champ optionnel dans `VaultState` changerait déjà le schéma persistant.
- **Risques.** Perte ou résurrection de versions en cas de restauration ou de purge, prolongation de la rétention de secrets, dépassement du plafond de 256 Mio, conflits de générations après rotation. Tester les pannes avant et après publication, le disque plein, la compatibilité des kits, la récupération, la biométrie et les tentatives de réécriture par un ancien client. Prévoir le blocage de l’utilisation automatique des valeurs ambiguës.
- **Alternative.** Un compagnon chiffré éviterait une migration immédiate du document principal. Il exigerait une enveloppe distincte, une liaison au coffre, une reprise cohérente des deux fichiers et une stratégie de reprotection lors de chaque rotation ou récupération. Deux renommages séparés ne constituent pas une transaction.
- **Décision appliquée en attendant.** Aucun changement de format, de clé, de paramètres AES-256-GCM ou Argon2id, de maître, de kit de 160 bits, de PDF, d’authentification Cloud ou de session. Aucun fichier de conflit créé.

## 5. Aide à l’import dans Playwright

Le scénario [« affiche des libelles utilisateur et l aide import »](../tests/e2e/workflows.spec.js) utilise une nouvelle page et un pont local par test. Les collections, écouteurs et appels simulés sont recréés. Aucune dépendance à un scénario précédent ni temporisation fixe trouvée dans ce scénario. La navigation attend la sortie animée du panneau précédent. Deux textes sont présents à la fois sur les boutons et dans l’aide.

**Cause reproduite sous condition.** Deux scripts d’initialisation séparés installaient une fonction globale puis l’appelaient. Dans une copie temporaire du scénario, inverser cet ordre produit `window.demoVault is not a function`, laisse le pont absent et fait échouer `vault-workspace` après 10 secondes. Le scénario corrigé passe trois fois même avec la globale rendue indisponible. Le pont et la fonction sont maintenant installés dans le même script. L’assertion vérifie aussi la section sélectionnée, le panneau visible, les deux boutons, leurs explications, les étapes et les liens. Aucun délai ajouté, aucune relance automatique.

**Attribution historique limitée.** L’ancien rapport ne donne ni le sélecteur défaillant ni une trace exploitable. Avant correction, 6 passages isolés et 50 tests voisins regroupés ont réussi. Les répétitions instrumentées sur copie temporaire ont réussi 65 fois, puis 32 et 40 fois sous ralentissement du processeur Chromium. L’ordre inversé démontre une dépendance réelle. Rien ne permet d’affirmer que cet ordre ou l’animation expliquait l’échec historique précis.

## 6. Validations exécutées sur Windows

Jeux de données synthétiques, ponts Tauri simulés pour Chromium et magasins Rust dans des répertoires temporaires. Vite a produit le site dans un dossier temporaire. Playwright a utilisé un serveur HTTP de bouclage, la résolution des hôtes externes bloquée dans Chromium, les délais de 30 secondes par test et 10 secondes par assertion du dépôt, sans nouvelle tentative.

| Contrôle | Résultat |
| --- | --- |
| `cargo check --offline --locked --manifest-path src-tauri/Cargo.toml` | Compilation de développement réussie. Avertissements de code inutilisé pour les variantes de catalogue, de champs personnalisés, de suppression et des méthodes encore réservées aux simulations. Cargo a aussi signalé le repli de la compilation incrémentale sur la copie de fichiers. |
| `pnpm check --offline --locked -- --test-threads=6` | **261 réussites, 0 échec, 5 ignorés**. Dont les 18 tests du [moteur](../src-tauri/src/store/offline/tests.rs) et les 3 tests du [service d’édition](../src-tauri/src/store/edit/tests.rs). Le passage ciblé intermédiaire du magasin avait donné 92 réussites. |
| `pnpm test:unit` et `python -B tests/test_tauri_static_app.py` | **116/116** et **9/9**. |
| `pnpm web:build --outDir <dossier temporaire>` | Réussite. Avertissement de Vite sur les fichiers JavaScript de plus de 500 ko après minification. |
| Playwright après correction | **5/5** en isolation, **35/35** dans un groupe de sept scénarios répété cinq fois. Nouveau groupe de dix scénarios répété trois fois via `pnpm test:e2e` depuis la racine, **30/30**. |
| Suite Playwright complète, quatre processus de test | **169/169**. Les trois ajouts dans [features.spec.js](../tests/e2e/features.spec.js) vérifient les deux références, l’absence de renvoi des secrets intacts et le choix obligatoire sans présélection en thèmes clair et sombre. |
| `git diff --check` et `rustfmt --check` sur les modules de fusion et d’édition | Réussite. |

**Incidents du banc d’essai.** Le premier passage général intermédiaire a donné 165/166. L’essai de l’extension cherchait ses scripts relativement au répertoire temporaire, avec une erreur `ENOENT`. Les deux scripts publics de l’extension ont ensuite été rendus disponibles dans ce répertoire. Avec la capture de traces diagnostiques, le compteur de lecture du champ synthétique a ensuite signalé 9 lectures au lieu de 0 dans les trois répétitions du test de l’extension, soit 27/30 sur le groupe. Avec la configuration ordinaire sans trace, la même assertion inchangée passe 3/3 puis dans les suites finales. Le test et le code de l’extension sont intacts.

**Portée des preuves.** Les tests Rust vérifient les références fausses, décalées, périmées et d’une autre session, le refus d’arbitrages incomplets, la conservation de valeurs en mémoire, la non-écriture en cas de conflit, la relecture du résultat et l’absence de sentinelles en clair dans les fichiers synthétiques. Le contrôle des diagnostics et des sources couvre le moteur et l’adaptateur. Il ne garantit pas l’absence de données dans toute capture externe de mémoire ou d’IPC. Les cinq essais ignorés portent sur le trousseau natif, la reprise OTP sous Windows, le presse-papiers Windows, Windows Hello et WebView2. Aucun test physique macOS ou Linux.

## 7. Conclusion et ordre de reprise

**Phase 3.1 non validée.** L’intégration et l’arbitrage local fonctionnent dans le périmètre démontré. La fermeture avec des versions encore contradictoires reste bloquante. Les deux valeurs, leurs dépendances et la décision causale doivent être retrouvées sans dépendre d’un état mémoire. Il faut d’abord approuver le support de stockage, puis démontrer sur profils synthétiques la migration, l’arrêt forcé avant et après remplacement, le redémarrage avec les deux versions, l’arbitrage et le deuxième redémarrage sans résurrection après rejeu.

Aucun travail d’identité d’installation ni de phase 3.3 engagé. Aucun accès à Supabase, Resend ou Cloudflare, aucune écriture Cloud et aucun transfert de coffre. Les modifications locales antérieures sont conservées. Aucun commit ni envoi Git.
