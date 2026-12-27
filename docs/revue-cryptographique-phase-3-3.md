# Clave Cloud · Dossier technique pour revue indépendante

26 décembre 2026 · Version locale de travail. **Aucune revue indépendante n’a été réalisée.**
Ce document distingue le protocole local v1, les contrôles SQL proposés et les exigences du futur transport. Le [rapport principal](phase-3-3a-preparation-infrastructure-supabase.md) donne la procédure d’essai. Les [arbitrages ouverts](decisions-securite-phase-3-3.md) restent soumis à décision.

## Périmètre et hypothèses

- Les deux extrémités Rust et leurs générateurs aléatoires sont supposés intègres pour l’opération considérée. Un administrateur de confiance dispose d’un coffre ouvert et d’un canal de comparaison indépendant. Un appareil compromis peut conserver ou divulguer ce qu’il a déjà déchiffré.
- Le serveur connaît le compte, les publiques, les noms choisis, les rôles, la chronologie, les destinataires et les tailles. Il n’obtient aucune privée d’installation ni secret de synchronisation. Les protections des métadonnées et de la disponibilité sont distinctes de la confidentialité du contenu.
- La passerelle est une autorité de contrôle d’accès. Sa compromission peut exposer le registre et les chiffrés ou fausser les projections SQL. Le contrôle final de la chaîne et du lot incombe à Rust sur chaque poste. La disponibilité, la complétude d’un historique présenté pour la première fois et l’absence de branches cachées ne sont pas garanties.
- Le périmètre `Scope` est le triplet ordonné projet, compte, coffre de 16 octets chacun. Le projet logique doit être fixé et authentifié par configuration avant tout raccordement. La référence textuelle Supabase ne tient pas dans un tel identifiant. Aucune troncature implicite. Fixer la représentation des UUID en ordre réseau et tester les correspondances sur les trois systèmes.

## Secrets, conservation et durée de vie

| Objet | Création et usage local | Forme publique ou persistante |
| --- | --- | --- |
| Identité d’installation | `Keys::generate`, identifiant aléatoire 128 bits, signature ECDSA P-256 et décapsulation ML-KEM-768 | `Identity { id, signing, receiving }`. Point non compressé de 65 octets et publique KEM de 1 184 octets. Marqueur local signé sous `installation`. |
| Privées | Le trousseau contient la privée KEM de 2 400 octets suivie du PKCS#8 de signature. À la restauration, contrôle des correspondances par publique de signature et encapsulation fraîche. | Aucune dans le registre. Les octets sont accessibles à Rust pendant l’usage. Les tampons gérés n’impliquent pas l’effacement de toutes les copies système ou de bibliothèque. |
| Secret de synchronisation | 32 octets aléatoires indépendants au départ et après retrait, conservés pour une simple admission | Exclusivement à l’intérieur des enveloppes. Aucune dérivation depuis le mot de passe, le TOTP ou le secours. Le format v6 ne consomme pas cette clé aujourd’hui. |
| Défi de possession | Aléa indépendant de 32 octets généré par A. Valeur attendue conservée chez A le temps de l’échange. | Défi encapsulé, empreinte de comparaison et réponse signée. Le journal conserve le reçu. Le vérificateur doit recevoir le défi pour vérifier sa signature. |
| Témoin local | Numéro et empreinte de tête par périmètre et identité, mémorisés dans le trousseau | La première confiance requiert une tête comparée. Une perte simultanée des témoins laisse la fraîcheur indécidable sans autre source. |

Sources à lire en priorité dans [crypto.rs](../src-tauri/src/cloud/devices/crypto.rs), [identity.rs](../src-tauri/src/cloud/devices/identity.rs) et [protocol.rs](../src-tauri/src/cloud/devices/protocol.rs). Voir également la [norme ML-KEM](https://csrc.nist.gov/pubs/fips/203/final) et le [format ECDSA de Web Crypto](https://www.w3.org/TR/WebCryptoAPI/#ecdsa). Le mécanisme de signature reste classique.

## Transcription v1 à vérifier

`E(d,x)` désigne les octets UTF-8 produits par `serde_json::to_vec(&(SUITE, d, x))`. La constante est `clave/device/v1/p256-sha256/mlkem768/hkdf-sha256/aes256gcm`. `H(d,x)` vaut SHA-256 de ces octets. Les tuples deviennent des tableaux, les octets des entiers, les structures suivent la déclaration Rust et les variantes utilisent le marquage externe de serde. Pas de flottants. `None` est `null` dans l’entrée. La signature ECDSA porte sur `E` avec SHA-256, au format fixe `r || s` de 64 octets. Ne pas pré-hacher une seconde fois.

1. `Head = {number, hash}`, `Change = {parent, at, actor, epoch, action}`, `Entry = {change, batch, signature}`. L’instant signé est exprimé en secondes Unix. Parent initial de numéro zéro et empreinte nulle. Le profil contient `identity, role, name, platform` dans cet ordre. Une demande contient `profile, nonce`.
2. Trier le lot complet de couples `(id, Envelope)` par les 16 octets de l’identifiant. L’engagement est `H("batch", lot)` pour Create, Grant et Revoke. Il est absent pour les autres actes. Le corps est `(scope, change, engagement)`. Signer sous `entry`. La nouvelle tête est le numéro précédent plus un et `H("head", corps)`. L’identité de la transition est indépendante des octets de la signature.
3. Pour chaque destinataire, encapsulation fraîche. `Envelope = {kem, nonce, ciphertext}` de tailles respectives 1 088, 12 et 48 octets. Le dernier champ comprend le secret chiffré et l’étiquette de 16 octets. Les données associées sont `E(usage, (contexte, identité_destinataire, kem, nonce))`. HKDF-SHA-256 sans sel fourni, secret partagé KEM en entrée et ces mêmes données comme information, sortie de 32 octets pour AES-256-GCM. Usage `epoch` avec contexte `(scope, change)` ou `possession` avec le contexte ci-dessous.
4. Pour une demande en attente, contexte `(scope, tête, administrateur, candidat)`. L’administrateur signe sous `challenge` la valeur `H("comparison", (contexte, enveloppe_défi))`. Le candidat vérifie la tête, les identités et la signature avant décapsulation. Sa réponse est le SHA-256 des 32 octets de défi. Signature sous `answer` de `(tête, administrateur, empreinte_comparaison, réponse)`. Le reçu contient `candidate, challenge, response, signature`.
5. A vérifie signature, défi, réponse attendue en temps constant, empreinte comparée séparément et rôle explicite. L’entrée Grant d’A engage le reçu et le nouveau lot. Le serveur vérifie la signature de la demande, le défi, la signature du reçu et l’autorisation. Il ne voit pas le secret de défi et ne peut pas certifier seul la décapsulation ni l’attention humaine. L’approbation signée de l’administrateur reste indispensable.

Reconstituer les structures typées avant vérification. La représentation `jsonb::text` diffère de cette transcription. Une passerelle doit refuser les doublons de champs avant conversion, les champs inconnus, les identifiants invalides, les valeurs hors borne, les encodages ambigus et les tailles excessives. Un parseur JavaScript ordinaire ne préserve pas tous les entiers `u64`. Figement du format, jeux d’essais Unicode et bornes interlangages restent à approuver. Le pont d’essai [publicVector.mjs](../tests/sql/publicVector.mjs) consomme seulement des structures ordonnées par Rust.

## Contrôles de conformité et de reprise

| Invariant | Contrôle disponible | À vérifier avant activation |
| --- | --- | --- |
| Un compte ne suffit pas | Accès directs retirés dans les migrations, rôle du vérificateur sans connexion | Vérification du JWT, session active, réauthentification, preuve de requête y compris pour les lectures et la reprise |
| Impossible de modifier un acte signé | `State::apply`, `Proposal::verify`, vérification Web Crypto sur données Rust | Vérifier une traduction unique du corps validé vers les paramètres SQL. Aucun champ de droit issu de React. |
| L’historique seul ne délivre pas une clé | `verify_history` vérifie la chaîne. `verify` exige en plus le lot courant et son ordre. | Politique de minimisation du journal avant admission. Preuve d’inclusion à spécifier si seul un destinataire doit recevoir son enveloppe. |
| Rejeu et ordre | Parent exact, horodatage non décroissant, délai strictement inférieur à 300 secondes, unicité des nonces dans le périmètre | Défi de transport à usage unique, consommation atomique, horloge serveur, perte d’accusé et resynchronisation du témoin |
| Révocation durable | `Revoke` signé par un autre administrateur, annulation des demandes, époque suivante, remplacement complet du lot | Révoquer les sessions d’appareil et les canaux, renouveler le contenu futur. La base ne peut garantir que l’émetteur a produit un secret neuf et identique pour tous. |
| Reprise incertaine | Comparaison de tête, historique signé et transaction tout ou rien | En cas de doute après remise d’un lot, geler la publication et considérer le secret comme potentiellement distribué jusqu’à réconciliation ou nouvelle rotation |
| Perte totale | Aucun secours automatique ni amorçage distant | Choix distinct des pouvoirs de récupération et d’administration. Préserver le secours local et ses archives. |

## Travaux attendus du réviseur

Rejouer les tests des [appareils](../src-tauri/src/cloud/devices/tests.rs), le [vecteur d’interopérabilité](../src-tauri/src/cloud/devices/tests/remote_registry.rs) et les [essais SQL](../tests/sql/registry.mjs) avec des identités synthétiques. Contrôler la conformité des encodages et des bibliothèques, la séparation des domaines, la génération des aléas, les erreurs génériques, la gestion des copies mémoire et le cycle de vie des témoins. Examiner l’approbation explicite du rôle, la récupération après interruption, les limites d’un administrateur défaillant et la correspondance entre l’état signé et les projections stockées.

Consigner version exacte des sources examinées, environnement, hypothèses, résultats reproductibles expurgés, sévérité, mesures proposées et contre-vérifications. Refuser toute conclusion sur une passerelle non livrée, un matériel non testé ou la confidentialité d’un futur instantané encore non spécifié.
