# Clave — Autorisation native face à une WebView compromise

13 décembre 2026 · Phase 2.2 · Coffres et profils synthétiques uniquement

**Conclusion.** Sur les chemins IPC examinés, en session ouverte, la WebView principale seule ne peut plus parcourir les références pour recevoir en clair les mots de passe, notes ou clés TOTP, ni déclencher silencieusement une sauvegarde ou un partage. Une décision positive du système est nécessaire pour chaque opération de ce type. La lecture d’un code temporaire et la copie vers le presse-papiers conservent des exceptions bornées. La validation native est partielle et limitée à Windows.

## 1. Architecture initiale et faiblesses

L’examen a précédé les modifications. Il a porté sur les [audits du 10](audit-2026-12-10.md) et [du 12 décembre](audit-securite-2026-12-12.md), le [passage des secrets dans Rust](phase-2-secrets-2026-12-13.md), la [validation 2.1 et son inventaire des 61 commandes](phase-2.1-security-validation-2026-12-13.md), le registre Tauri, les capacités et les chemins appelants. Aucun rapport autonome de phase 1 trouvé dans le dépôt. La fenêtre principale dispose de 57 commandes et la fenêtre de suggestion de quatre. Les permissions des plugins sont distinctes.

Dans `vault_view.rs`, le HMAC-SHA-256 couvre position, date de mise à jour, catégorie, plateforme, identifiant, site, mot de passe, notes et graine TOTP. Les champs variables sont préfixés par leur longueur. Rust vérifie la longueur de 43 caractères et compare à temps constant au résultat recalculé. La clé de vue est renouvelée au verrouillage. Une référence reste réutilisable tant que la clé et les champs couverts restent identiques, sans expiration individuelle. Retrouver exactement le même état dans la session peut donc rendre la même référence valide. Elle prouve la correspondance de la fiche. Elle ne prouve aucune intention humaine. Le calcul est conservé.

## 2. Risques identifiés

Le chargement remet les références à React. Une interface compromise a donc déjà des références valides. Une simple limitation par minute permettrait encore une collecte lente. Le lien de partage donne accès au secret partagé. Une sauvegarde chiffrée avec un mot de passe choisi dans la WebView peut exposer le coffre entier. La consultation de la graine TOTP donne accès aux codes futurs. La copie native évite le retour de la valeur par IPC mais place le secret dans un canal système partagé.

Les analyses, la corbeille, l’historique, les prévisualisations et les restaurations rendent des indicateurs ou des vues réduites. La génération indépendante et `copier_texte` traitent des valeurs nouvelles ou déjà fournies par le client. Les suggestions de bureau et le canal de l’extension ont leurs propres contrôles. Les entrées saisies, la création initiale du kit, la récupération par preuve et les mutations du coffre constituent des frontières distinctes.

## 3. Protections ajoutées

- `src-tauri/src/authorization.rs` centralise décision, compteurs, échéances et consommation. `native_prompt.rs` contient les adaptateurs système. `Cargo.toml` et `Cargo.lock` déclarent les dépendances nécessaires.
- `src-tauri/src/lib.rs` applique la politique aux commandes et aux réponses, et révoque les opérations à la fermeture de la fenêtre principale. `autofill.rs` revérifie la session lors des changements de configuration et de la copie du code de liaison.
- `src/lib/vaultSecrets.js`, `src/components/vault/EntryList.jsx`, `entryParts.jsx` et `src/style.css` permettent de demander un code après refus de l’aperçu. `src/hooks/useSecretField.js` masque une valeur déjà visible à la perte de focus, tout en laissant aboutir une demande pendant le dialogue. Page masquée, changement de référence et démontage invalident la demande côté interface.

Aucun changement des algorithmes Argon2id ou AES-256-GCM, du format, des migrations ou de la cryptographie du secours. Aucun coffre utilisateur utilisé.

## 4. Fonctionnement de l’autorisation native

1. Rust contrôle la fenêtre principale et la session, mémorise la génération de fermeture et démarre un délai de 30 secondes, attente comprise. Il vérifie la visibilité de la fenêtre en production. L’horloge monotone et l’heure système bornent la durée, y compris en cas de veille ou de retour en arrière de l’heure système.
2. Pour une fiche, Rust vérifie la référence et lit les libellés dans le coffre. Le dialogue précise action, catégorie, position, nom et identifiant. Les caractères de contrôle et plusieurs caractères directionnels sont neutralisés, les libellés abrégés après 64 caractères. Aucun champ de mot de passe, note ou graine n’est utilisé pour composer le texte.
3. Le dialogue s’exécute sans tenir le verrou du coffre. Seule la réponse positive de l’adaptateur natif permet de poursuivre. Annulation, fermeture, erreur ou expiration entraînent un refus. Le délai limite le droit, le dialogue peut rester visible après son expiration.
4. Le permis Rust non sérialisable reste dans l’appel d’origine. Il lie l’instance de politique, la session, la génération de fenêtre, l’action et la cible complète éventuelle. La première tentative retire le contenu, même si elle échoue. Le partage lie aussi destination et options. Les arguments privés de chaque appel restent dans cette invocation. Aucune commande ne distribue ou ne rachète un jeton.
5. Les lectures revérifient la référence au moment de l’usage. Les réponses sensibles vérifient à nouveau session, fermeture et délai au début de la sérialisation. Un verrouillage renouvelle la clé et change le compteur de session. Une fermeture de la fenêtre principale révoque les demandes en cours même quand Clave reste dans la zone de notification. Masquer cette fenêtre ne ferme pas la session de remplissage.

## 5. Opérations nécessitant une confirmation

| Opération | Règle effective |
| --- | --- |
| Mot de passe en clair, note privée, graine TOTP, affichage explicite d’un code | Une confirmation par opération, même pour la première lecture. Rust ne peut pas distinguer un clic React d’un appel scripté. |
| Partage | Confirmation de la fiche, du serveur normalisé, de la durée et des champs facultatifs. Les adresses normalisées au-delà de 256 octets sont refusées pour limiter le texte du dialogue. Cela peut exclure un serveur personnalisé à chemin très long. |
| Export | Confirmation systématique avec avertissement sur la portée et le mot de passe de sauvegarde. |
| Nouveau kit, changement du mot de passe maître, activation et désactivation de la biométrie | Confirmation en plus des vérifications existantes. La récupération depuis un coffre verrouillé reste accessible avec la preuve de secours. |
| Remplissage bureau et extension, rotation et copie du code de liaison, protection de l’écran, verrouillage de session et mise en veille | Confirmation avec les valeurs demandées. |
| Copie du mot de passe ou du code temporaire, aperçu TOTP | Exceptions limitées décrites ci-dessous. |

## 6. Protection contre l’automatisation

- **Copies** — trois tentatives au maximum sans dialogue pour une seule référence par session, communes aux mots de passe et codes. Une copie sans minuterie, une autre référence, un intervalle inférieur à deux secondes ou un dépassement entraîne une confirmation. La marge permet de répéter un collage raté et de copier le second facteur. Une tentative compte même en cas d’échec ultérieur.
- **Aperçu TOTP** — six demandes automatiques au maximum pour une seule référence par session, soit environ trois minutes de renouvellement normal. Un autre accès ou un dépassement entraîne un refus silencieux de l’aperçu. « Voir 2FA » demande une autorisation, « Copier » utilise la politique de copie. Aucun dialogue lancé en boucle par le rafraîchissement.
- **Lectures** — le dialogue distingue une référence différente de la première, des consultations à moins de deux secondes ou au-delà de trois demandes. Même une demande isolée de secret durable exige une confirmation.
- **Concurrence** — une seule confirmation en attente, sans file d’approbations. Après un refus ou une erreur, cinq secondes de pause limitent la répétition immédiate. Les budgets ne se reconstituent pas en attendant ou en rechargeant React. Ils sont liés à la session Rust. Les seuils sont des choix d’usage à mesurer, sans prétention de détecter avec certitude un automate.

## 7. Modifications des commandes IPC

Les 61 noms et la séparation des fenêtres sont conservés. `generer_totp` accepte `demande` facultatif. Vrai impose la confirmation, faux ou absent applique le budget. Les commandes de consultation, copie ciblée, partage, export et administration attendent la décision dans Rust. Les retours de consultation, code, partage, export et création de clé passent par `SessionReply`. Les copies de secrets ne renvoient aucune valeur secrète. Aucun argument JavaScript d’approbation n’est accepté comme preuve. Les commandes de chargement, d’import, de génération, d’activité, de maintenance et les quatre commandes de suggestion conservent leurs rôles.

## 8. Tests ajoutés et résultats

| Vérification | Résultat et portée |
| --- | --- |
| `pnpm check` | 159 réussites, zéro échec. Trois essais système sur demande, dont deux exécutés séparément ci-dessous. |
| `authorization.rs` | Cinq tests couvrent refus sans décision positive, erreur native simulée, mauvais accès ou action, réutilisation, expiration et réponse tardive, fermeture logique, verrouillage puis réouverture, demandes simultanées, export et réglages refusés, copies rapprochées ou sans minuterie, rotation lente et épuisement des aperçus. Les tests injectent la décision dans Rust et font varier les horodatages. |
| `pnpm test:unit` et `python -B tests/test_tauri_static_app.py` | 85 tests JavaScript et six contrôles statiques réussis. Ces derniers vérifient notamment le registre IPC. |
| `pnpm test:e2e --workers=3` | 91 scénarios réussis avec pont simulé. `tests/e2e/workflows.spec.js` ajoute la demande explicite après refus de l’aperçu et le passage de focus pendant une consultation. |
| `pnpm web:build` et `cargo check --locked --manifest-path src-tauri/Cargo.toml --lib` | Compilation de l’interface et vérification de la bibliothèque Windows réussies. Avertissement de construction Vite sans échec. |

## 9. Validations natives effectuées

- `native_validation::windows_ipc` réussi. Deux vraies WebViews Windows, profil éphémère, commandes sélectionnées et coffre synthétique. Le test vérifie les refus de la fenêtre secondaire, la lecture autorisée, l’export refusé malgré `approved: true` et le refus après verrouillage. Le routage Tauri est réel. La décision et le passage du contrôle de visibilité pour ces fenêtres cachées sont spécifiques à la compilation de test.
- `native_prompt::windows_cancel_is_not_consent` réussi. Fermeture automatique d’un vrai dialogue Windows de test identifié par son titre et son processus. Cette vérification porte sur l’annulation sans fenêtre parente. Aucun clic positif réel ni parcours complet de consentement avec la fenêtre principale n’a été validé.
- Le troisième essai système, presse-papiers Windows isolé, n’a pas été relancé. La station isolée avait été refusée en phase 2.1. Aucun usage du presse-papiers personnel comme solution de repli. La fermeture pendant une opération est testée au niveau du mécanisme Rust, sans destruction réelle d’une fenêtre de production.

## 10. Limites par plateforme

| Plateforme | Adaptateur livré | Niveau de vérification |
| --- | --- | --- |
| Windows | [MessageBoxW](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-messageboxw) rattachée au HWND de Clave, Annuler par défaut, seul OK accepté | Compilation et deux essais ci-dessus. Libellés des boutons fournis par Windows. |
| macOS Intel et Apple Silicon | [NSAlert](https://developer.apple.com/documentation/appkit/nsalert/runmodal%28%29) sur le thread principal, modal pour l’application, second bouton explicite | Vérifications Cargo des deux cibles interrompues dans `objc2-exception-helper` faute de compilateur `cc` pour ces cibles. Compilation et exécution à confirmer sur Mac. |
| Linux x86-64 | [GtkDialog](https://docs.gtk.org/gtk3/method.Dialog.run.html) avec parent GTK, réponse Annuler par défaut et acceptation explicite | Vérification croisée interrompue dans les dépendances GLib/GIO, `pkg-config` non configuré pour la cible. Compilation et comportement X11 et Wayland à confirmer. |

Une erreur d’ouverture du dialogue entraîne un refus. Aucun remplacement par une confirmation React. Le code des adaptateurs macOS et Linux reste à valider sur ces systèmes.

## 11. Risques résiduels

- Une WebView compromise peut choisir la première cible des copies et celle des aperçus, différentes l’une de l’autre. Elle peut recevoir des codes valides et provoquer une écriture dans le presse-papiers. Les compteurs repartent à la nouvelle session. Un gestionnaire de presse-papiers ou un logiciel local peut conserver des copies.
- Les saisies dans React restent observables, notamment les mots de passe maître et de sauvegarde. L’interface peut substituer un mot de passe de sauvegarde avant une exportation réellement approuvée. Le lien de partage, la nouvelle clé et tout secret affiché deviennent accessibles à la WebView. Aucune garantie d’effacement physique ou de rappel d’un message déjà sérialisé.
- Les dialogues système ne fournissent ni bureau sécurisé ni authentification de la personne. Une interface trompeuse peut inciter à valider une vraie demande. Les libellés de fiches peuvent se ressembler et les métadonnées affichées dans la fenêtre système peuvent apparaître sur une capture. Les sollicitations répétées et le déni de service restent possibles.
- Les mutations, imports, suppressions et restaurations ne sont pas tous soumis à confirmation native. `signaler_activite` reste piloté par JavaScript, qui peut simuler l’activité ou demander un délai nul. Les délais de copie restent choisis par le client dans les valeurs admises. La protection des lectures ne garantit donc ni l’intégrité complète du coffre ni une durée maximale de session.
- La révocation empêche une nouvelle consommation et bloque une réponse encore à sérialiser. Elle ne défait pas une écriture terminée, un appel système ou réseau déjà lancé. Si la régénération du secours aboutit avant le rejet d’une réponse tardive, l’ancien kit peut déjà être invalide. Il faut alors régénérer un kit avec le mot de passe maître.

## 12. Recommandations, non implémentées

1. Avant publication, valider par plateforme l’approbation et le refus avec fenêtre parente réelle, le changement de focus, la veille, le verrouillage, la fermeture, les libellés longs, l’accessibilité et la concurrence. Refaire le test du presse-papiers dans une station jetable.
2. Prioriser un flux natif de saisie du mot de passe de sauvegarde et d’écriture du fichier, puis de remise du kit de secours avec gestion des interruptions. Étudier une réauthentification système pour ces opérations.
3. Déplacer les préférences d’inactivité et de copie dans Rust, étudier un signal d’activité indépendant et un mode sans exception silencieuse. Mesurer les seuils sur des usages synthétiques avant de les ajuster.
4. Traiter séparément l’intégrité des mutations, les destinations de remplissage et l’exposition des métadonnées. Faire relire la séparation des privilèges et les transitions de session par une équipe indépendante.
