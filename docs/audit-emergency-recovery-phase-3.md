# Clave — Audit ciblé du kit de secours après la phase 3

14 décembre 2026 · Revue interne et essais sur données synthétiques · Windows

## Verdict

**Oui pour un coffre intact et un kit actif.** Dans les essais Rust, une instance sans session a retrouvé le contenu témoin avec le kit et un nouveau mot de passe, sans recevoir l’ancien. Le kit conservé fonctionne après rotation. Un remplacement confirmé a fait échouer l’ancien kit et permis au nouveau de récupérer le coffre.

**La récupération n’est pas inconditionnelle.** Le kit ne contient ni les données ni la clé de données brute. Il faut conserver le coffre chiffré et son enveloppe de récupération correspondante. Un PDF généré pendant le remplacement peut ne jamais avoir été activé. La présence d’un emplacement de récupération dans les paramètres ne garantit pas que son propriétaire possède une copie utilisable.

Aucune correction appliquée. Les références de lignes se rapportent aux sources locales de phase 3, y compris les modifications non commitées. Aucun coffre utilisateur ni aucune sauvegarde de production examinés.

## 1. Parcours cryptographique

### Création et remise du kit

1. Dans `src-tauri/src/store.rs:401–432`, la création vérifie la politique des huit caractères et génère une clé de données (DEK) de 32 octets, ou reprend la clé existante lors d’une migration historique.
2. `generate_recovery_key` (lignes 1508–1535) tire **20 octets aléatoires indépendants** avec OsRng. Le Base32 sans remplissage donne 32 caractères, présentés en huit groupes de quatre. La normalisation conserve les alphanumériques ASCII, passe en majuscules et assimile 0 à O, 1 à I et 8 à B. Une différence de présentation peut donc être acceptée. Une clé normalisée doit faire 32 caractères.
3. Les branches maître et secours dérivent chacune une clé de 32 octets à partir de leur propre secret et d’un sel aléatoire distinct de 16 octets. Argon2id v19, 65 536 Kio, 3 passes, parallélisme 4. Chaque branche chiffre **la même DEK** par AES-256-GCM. Le mot de passe ne participe pas à la dérivation de secours.
4. L’authentification v3 lie à chaque enveloppe le rôle `master` ou `recovery`, le format, la dérivation, le coût et le sel par données associées. Chaque chiffrement utilise un nonce aléatoire de 12 octets. Le résultat stocké encode en Base64 le nonce, le chiffré et l’étiquette. Voir `store.rs:1336–1385, 1441–1505, 1610–1645`. Les anciens emplacements PBKDF2-HMAC-SHA256 restent lisibles avec leur convention antérieure.
5. Le code est transmis à React à la création. Après chargement, l’application l’affiche en deux lignes et propose copie, téléchargement PDF ou transcription. Le PDF local contient le code en clair. Il n’embarque ni la DEK ni une sauvegarde. La confirmation initiale est une case déclarative. Voir `src/App.jsx:375–393`, `src/components/overlays/RecoveryKitDialog.jsx:31–76` et `src/lib/emergencyKit.js`.

### Ce qu’il faut conserver

| État | Éléments nécessaires pour récupérer sans l’ancien mot de passe |
| --- | --- |
| Création actuelle, données v4 et authentification v3 | Kit actif, fichier de données et fichier d’authentification correspondant. Les noms applicatifs sont `passwords.json` et `auth.json`. Une configuration interrompue peut utiliser `auth.pending` sous conditions. |
| Après rotation v5 | Kit actif et fichier de données v5 complet. L’en-tête contient la génération, les enveloppes et les paramètres. L’ancien fichier d’authentification séparé ne prime pas sur la v5. |
| Export chiffré | Son propre mot de passe d’export. Le kit n’ouvre pas cet export autonome. |
| Copie historique complète | Le kit ou le mot de passe valable pour cette copie. La rotation courante ne la modifie pas. |

La DEK chiffre le document logique comprenant les catégories, les accès, l’historique et la corbeille. En v4, les données associées du document couvrent format, version et algorithme. En v5, elles couvrent la sérialisation de l’en-tête entier, y compris les enveloppes, la génération et l’éventuel accès biométrique. L’intégrité accrue a une contrepartie de disponibilité détaillée au § 4.

### Récupération effective

L’écran `src/components/auth/LockScreen.jsx:48–94,142` demande la clé et un **nouveau** mot de passe confirmé. `src/App.jsx:403–418` transmet ces deux valeurs à `recuperer_coffre`. La commande Rust (`src-tauri/src/lib.rs:700–717`) passe par le contrôle des tentatives et l’époque de session.

Dans `src-tauri/src/store/rotation.rs:203–220,325–353`, Rust dérive la clé de secours et ouvre la DEK courante. L’essai du **nouveau** mot de passe sur l’ancienne enveloppe maître sert à refuser sa réutilisation. Aucun ancien mot de passe n’est attendu. Une instance de travail lit le coffre avec la DEK ainsi retrouvée. Aucun trousseau biométrique, ancienne DEK archivée ou ancien kit n’est requis.

La récupération elle-même renouvelle la DEK. La même clé de secours enveloppe la nouvelle DEK avec un sel neuf. La nouvelle branche maître utilise le nouveau mot de passe. L’accès rapide est retiré. Après publication, la session précédente est invalidée et un ticket temporaire permet à React de charger le coffre puis de confirmer son ouverture.

### Rotation et remplacement

- **Changement du mot de passe et changement biométrique.** Si un kit est déclaré, sa saisie est obligatoire. Sa DEK doit correspondre à la DEK ouverte. Une saisie incorrecte bloque la rotation. Si le propriétaire a perdu son kit mais connaît son mot de passe, il peut d’abord en préparer un nouveau.
- **Remplacement explicite.** Une autorisation native et le mot de passe permettent de préparer en mémoire une nouvelle DEK, un nouveau kit et les enveloppes. L’actuel reste actif. La personne peut enregistrer le nouveau kit, cocher la confirmation et saisir son code. Une deuxième autorisation native précède la vérification cryptographique de la saisie. L’attente expire après cinq minutes ou au verrouillage, à l’annulation ou à la fermeture. Voir `rotation.rs:115–127,221–324,355–365`, `lib.rs:649–697`, `src-tauri/src/authorization.rs:88–90` et `src/components/settings/SettingsView.jsx:102–106,170–210`.
- **Publication.** Chaque enveloppe préparée est rouverte et comparée à la nouvelle DEK. Sous verrou, Rust relit le dernier état, le rechiffre, écrit un temporaire voisin, le synchronise, le relit, compare les octets et le déchiffre pour comparer le document complet. Le renommage est le point de bascule. Windows utilise MoveFileExW, Unix un remplacement suivi de la synchronisation du répertoire. Voir `rotation.rs:377–460`.
- **Révocation.** La nouvelle génération ne contient plus l’ancienne enveloppe de secours après remplacement. L’ancienne DEK n’ouvre plus la charge courante. Le verrouillage invalide les références de session et la génération entraîne le renouvellement du jeton d’association de l’extension. Un secret système résiduel n’ouvre plus un coffre v5 sans enveloppe biométrique correspondante.

## 2. Résultats par scénario

Les tests Rust cités se trouvent dans `src-tauri/src/store/rotation/tests.rs` (R) et `src-tauri/src/store.rs` (S). Ils exécutent les primitives et les lectures et écritures du magasin sur des données temporaires synthétiques. Les pannes et les fournisseurs système simulés sont indiqués séparément.

| Scénario | Résultat et preuve | Portée |
| --- | --- | --- |
| Perte du mot de passe | Réussi. Création, ajout d’un accès, nouvelle instance sans session, récupération par le kit et comparaison du mot de passe déchiffré de l’accès avec le témoin. Ancien mot de passe maître refusé. Même kit utilisable une deuxième fois. | S:2507–2546. La première instance existe encore lors de la première réouverture, sans partage de sa DEK avec la seconde. |
| Après changement du mot de passe | Réussi. Ancienne enveloppe séparée remise en place, ancien mot de passe et ancienne DEK refusés, notes relues, verrouillage puis récupération avec le kit initial. | R:34–65. Le nouveau mot de passe est utilisé pour une vérification préalable, puis la session est verrouillée avant le secours. |
| Après rotation complète | Réussi. Les anciennes DEK échouent sur la nouvelle charge. L’historique et la corbeille sont comparés et une sauvegarde synthétique est réimportée. | R:34–65, 83–106, 297–320. |
| Révocation biométrique | Réussi. Après deux enrôlements et un retrait, l’ancien secret conservé échoue. Le kit récupère le coffre après verrouillage. | R:129–162. Enveloppes et chiffrement réels, secrets système synthétiques. Aucun capteur ni trousseau réel testé. |
| Remplacement et rejet de l’ancien kit | Réussi. Le candidat ne fonctionne pas avant activation. Une saisie incorrecte est refusée. Une modification faite pendant l’attente est retrouvée après récupération. L’ancien kit échoue et le nouveau réussit deux fois. | R:83–106. Le nouveau code est passé directement au magasin sans enregistrer de PDF. |
| Réouverture après interruption | Réussi. Annulation, expiration provoquée, verrouillage puis destruction du magasin avec une préparation en attente. Après reconstruction, candidat refusé et ancien kit accepté. | R:109–127. Redémarrage du magasin dans le même processus, sans arrêt forcé de Tauri. |
| Échec d’écriture et de remplacement | Réussi. Erreurs StorageFull injectées après scellement, création, écriture, synchronisation et vérification. Fichier publié inchangé. Altération du temporaire et véritable échec du renommage après retrait du temporaire. Kit précédent utilisable. | R:186–241. Le disque n’a pas été saturé physiquement. |
| Corruption pendant activation d’un kit | Réussi. Temporaire réellement tronqué après synchronisation, publication refusée, nouveau kit refusé, récupération avec l’ancien et catégorie retrouvée. | R:322–339. Injection au niveau de la publication, sans interaction graphique. |
| Après bascule avant nettoyage | Réussi. Le rétablissement du seul ancien fichier d’authentification n’annule pas la rotation. | R:34–65. Reconstruction de l’état résiduel, sans panne électrique. |
| Code invalide ou altéré | Réussi. Code court, mauvais kit et absence de kit refusés selon le parcours. Minuscules et espaces acceptés. Une substitution significative d’un seul caractère est refusée dans la contre-épreuve indépendante. | S:2507–2546, R:67–106, § 3. |
| En-tête ou charge altérés | Refus conforme. Génération changée, emplacement de secours retiré, biométrie modifiée ou charge endommagée empêchent l’ouverture. Aucun repli automatique. | R:243–270. La protection de l’intégrité peut rendre le coffre indisponible. |
| Compatibilité | Réussi pour le kit PBKDF2 après migration de l’authentification maître, l’ajout de secours à un ancien coffre sans kit et le refus d’un fichier d’un autre coffre. | S:2577–2615, 2642–2659, 2717 et suivantes. La migration PBKDF2 testée commence par une ouverture avec mot de passe. |
| Concurrence et autorisations | Une seule publication concurrente aboutit. Permission, référence, défi et ancien jeton refusés après rotation. | R:272–295, tests de `authorization.rs` et `autofill.rs`. Concurrence dans un processus. |

## 3. Exécution et limites de preuve

- **21 tests Rust réussis, aucun échec.** Binaire de test Windows existant `clave_lib-2f44fe0106e57941.exe` du 14 décembre, postérieur aux sources du magasin examinées. Aucune recompilation pendant l’audit. Première sélection de 19 tests en 153,64 s, puis 2 tests en 6,76 s sur la séparation des rôles et le ticket d’ouverture. Les fichiers de test sont gérés par les répertoires temporaires de la suite.
- **5 tests Node réussis** avec `node --test tests/unit/tags-and-kit.test.js`. Deux portent sur le kit, dont le contrôle du PDF contenant le code et le refus d’une clé vide. Les trois autres concernent les étiquettes.
- **Contre-épreuve indépendante en mémoire** avec Node 24.22.3. Deux codes synthétiques de 20 octets, génération réelle des deux PDF par `buildEmergencyKitPdf`, extraction et comparaison des deux lignes de chaque document, vérification de l’absence de chiffrement PDF. Huit processus enfants successifs ont reproduit la structure cryptographique v5 avec Argon2id et AES-256-GCM. Chaque processus de création abandonne son secret maître. Seuls le document chiffré synthétique et le code nécessaire passent à la lecture suivante. La valeur témoin a été vérifiée au déchiffrement.
- Les huit opérations ont couvert création, rotation avec le même kit, remplacement, refus de l’ancien kit, acceptation du nouveau, refus d’un caractère modifié, refus après modification du sel maître et réouverture de la copie antérieure avec son ancien kit. Cette expérience vérifie un modèle indépendant et le générateur PDF du projet. Elle ne prouve pas l’interopérabilité binaire avec Rust ni le redémarrage de l’exécutable Clave.
- **Non démontré** — fermeture et relance du bureau Tauri sur profil isolé, impression puis ressaisie depuis une feuille, écriture sur support physiquement plein, coupure électrique, restauration après perte du fichier courant, capture biométrique native, macOS et Linux. Les tests React avec pont simulé ont été lus sans être comptés comme preuve cryptographique. Les scénarios ont été répartis entre plusieurs tests, sans prétendre avoir exécuté toute la séquence dans une unique application graphique.

### Reproduire la sélection Rust avec le binaire de test existant

Depuis la racine du dépôt sous PowerShell, sur le même environnement de compilation.

```powershell
$tests = '.\src-tauri\target\debug\deps\clave_lib-2f44fe0106e57941.exe'
& $tests store::rotation::tests store::tests::recovery store::tests::migrates_pbkdf2 store::tests::mixed_vault store::tests::legacy_auth_file store::tests::interrupted_setup store::tests::master_password_can_be_changed authorization::tests::rotation_revokes autofill::handshake_tests::rotation_rejects --test-threads=3
& $tests store::tests::kdf_parameters_and_key_roles_are_bound store::tests::opening_is_private_single_use_and_cancellable --exact --test-threads=1
node --test tests/unit/tags-and-kit.test.js
```

## 4. Risques et recommandations par criticité

Aucun contournement de la vérification cryptographique observé dans les essais. Les priorités suivantes portent principalement sur le risque de perte d’accès. Les cas issus de la seule revue de code sont signalés.

### Priorité élevée — Prévenir la perte de l’unique copie utilisable

**A. PDF provisoire indiscernable d’un kit actif.** Le générateur reçoit la clé et la date, sans état d’activation ni identifiant stable du kit. Le document indique que la clé ouvre le coffre. Pourtant, après expiration, annulation ou échec de publication, ce PDF ne fonctionne pas. Le même nom de téléchargement est proposé pour plusieurs kits le même jour. Le propriétaire qui détruit l’ancien trop tôt puis oublie son mot de passe peut perdre tout accès. Ce risque combine le contenu PDF vérifié et les refus Rust observés.

**Recommandation.** Mentionner sur chaque PDF de remplacement qu’il faut confirmer l’activation et conserver l’ancien jusqu’au succès. Fournir un identifiant public du kit, stable lors des rotations qui le conservent et renouvelé au remplacement, consultable après redémarrage. Éviter un identifiant fondé uniquement sur la génération de la DEK, qui change aussi quand le kit reste valable.

**B. Remplacement possible sans sauvegarde durable.** Le code reste visible et copiable à côté du champ de vérification. La case, la ressaisie et l’autorisation native attestent une action et la connaissance du code. Elles ne démontrent ni téléchargement terminé, ni conservation sur un autre support. Le test Rust active effectivement un kit sans PDF. Le bouton de téléchargement déclenche un clic sur un lien sans accusé de réception du stockage. À la création initiale, le coffre est configuré avant la remise de la clé à React. Une fermeture à cet instant peut laisser une clé active que personne n’a reçue. Ce dernier cas résulte de la revue de code.

**Recommandation.** Séparer présentation et vérification, masquer le code après passage à la vérification, demander une ressaisie depuis le support conservé, prévoir la reprise d’une remise initiale interrompue et proposer un contrôle du kit sans rotation. Ne pas imposer un PDF à la personne qui choisit le papier. Ne jamais présenter la conservation physique comme vérifiable par logiciel.

**C. Dépendance aux fichiers et à l’intégrité de l’en-tête.** Sur v5, une altération d’une autre branche peut empêcher la récupération même si la clé de secours est exacte. Le refus a été observé pour la biométrie modifiée en Rust et pour le sel maître dans le modèle indépendant. Sur v4, perdre l’enveloppe séparée prive le kit du matériau qu’il doit déchiffrer. En l’absence d’une autre copie valide, la perte peut être définitive.

**Recommandation.** Expliquer sur le kit qu’il faut aussi une copie chiffrée cohérente. Proposer une vérification de restauration sur copie isolée et distinguer l’export autonome du coffre complet. Conserver la vérification des données associées. Une récupération qui ignorerait l’étiquette d’authentification compromettrait l’intégrité.

**D. Incertitude après incident de stockage.** Sur Unix, `rotation.rs:410–431` peut retourner un succès après renommage lorsque la synchronisation du répertoire échoue. Le marqueur de retrait est alors omis. L’état visible peut être nouveau sans garantie de persistance après coupure. La destruction immédiate de l’ancien kit devient risquée. Cas identifié par lecture, sans panne physique reproduite.

**Recommandation.** Distinguer « publié » et « durabilité confirmée », conserver les deux supports en cas de doute, proposer une vérification à froid. Tester la perte d’alimentation sur volumes jetables sans réactiver automatiquement une ancienne clé.

### Priorité moyenne — Réduire les erreurs de diagnostic et de migration

**E. Présence d’un kit, erreur de lecture et remise effective confondues.** `store.rs:382–392` ramène une erreur de lecture à `recovery_configured = false`. Le lien de récupération peut disparaître. À l’inverse, la simple présence d’une enveloppe ne prouve pas sa validité. Pour une authentification ancienne antérieure à la v3, `read_state(true)` accepte l’absence du fichier de données comme un coffre vide historique. En récupération, ce cas pourrait conduire à publier un coffre vide et retirer l’ancienne authentification. Ce chemin n’a pas été exécuté. Il ne concerne pas une v5 intacte.

**Recommandation.** Distinguer absence, état illisible et présence déclarée. Pour un ancien coffre sans données, signaler l’ambiguïté avant migration et préserver les éléments de récupération. Ajouter un essai depuis une authentification v2 avec kit, directement après redémarrage et sans ouverture maître préalable.

**F. Échec après publication ambigu.** Le candidat est consommé avant l’écriture finale (`rotation.rs:311–323`). En cas d’erreur d’écriture, une nouvelle préparation est nécessaire. À l’inverse, le nouveau mot de passe peut déjà être actif si la commande de récupération réussit mais que le chargement ou la confirmation du ticket échoue (`lib.rs:700–717`, `App.jsx:358–373,403–418`). L’interface regroupe ces erreurs dans un même traitement. Revue de code uniquement pour la défaillance IPC.

**Recommandation.** Signaler séparément échec avant bascule, résultat inconnu et échec d’ouverture après bascule. Indiquer quel support conserver, effacer le candidat inutilisable de l’affichage et permettre une nouvelle préparation explicite.

**G. Copies antérieures et kit compromis.** Un détenteur du kit actif et du coffre peut récupérer sans mot de passe, conformément au modèle. Modifier le mot de passe ou retirer la biométrie conserve volontairement ce kit. Une copie complète antérieure reste ouvrable avec son ancien kit. L’identifiant aléatoire de génération ne détecte pas un retour intégral à cet état. La contre-épreuve indépendante l’a montré sur une copie synthétique.

**Recommandation.** En cas de divulgation, remplacer explicitement le kit et traiter les anciennes copies comme potentiellement exposées. Si la détection de restauration malveillante est requise, étudier un témoin de fraîcheur extérieur au dossier restaurable, avec une procédure de restauration légitime.

### Priorité complémentaire — Validation avant diffusion

Sur un profil de bureau jetable, automatiser un scénario continu depuis le premier affichage du kit jusqu’au redémarrage réel, en vérifiant une entrée témoin, l’historique et la corbeille. Répéter après changement maître, retrait biométrique et changement de kit. Interrompre le processus avant et après le renommage, puis vérifier séparément les deux kits sur des copies isolées. Tester aussi le dépassement du délai d’ouverture et les erreurs de trousseau. Ces contrôles restent à réaliser.

## 5. Conclusion opérationnelle

Le secret du kit est indépendant du mot de passe. Le coffre actuel fournit l’enveloppe nécessaire pour retrouver la DEK courante. **La phase 3 préserve ce parcours lors des rotations testées.** La principale réserve pour le propriétaire est de savoir si le document conservé correspond bien au kit actif et si une copie intacte du coffre existe encore. En cas d’interruption pendant un remplacement, conserver les deux kits jusqu’à vérification.

Repères techniques pour les primitives étudiées — [RFC 9106, Argon2](https://www.rfc-editor.org/rfc/rfc9106.html) et [NIST SP 800-38D, GCM](https://csrc.nist.gov/pubs/sp/800/38/d/final). Les conclusions sur Clave reposent sur les sources locales et les essais décrits ci-dessus.
