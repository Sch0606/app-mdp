# Clave Cloud — Architecture et périmètre

Phase 2, Clave 0.3.9, arbre de travail sur `b4253f9`. La migration `20261220193234` reste la seule en place. Le client gère le compte et la reprise optionnelle. Aucun transfert de coffre ni canal Realtime actif. Voir le [rapport de validation](phase-2-cloud-report.md).

## Constats dans le dépôt avant conception

| Zone | Fonctionnement observé | Conséquence |
| --- | --- | --- |
| `package.json`, `src/main.jsx`, `src/App.jsx` | pnpm 10.28.2, React 19, Vite 8, CSS, Motion. Le démarrage interroge `auth_status` et la biométrie. États loading, locked et unlocked. Le pont de démo est réservé au développement. | Conserver ce chemin hors ligne. Le compte a un cycle distinct. |
| `src-tauri/src/lib.rs`, `store.rs` | Tauri 2, état partagé `Arc<Mutex<PasswordStore>>`, répertoire applicatif, un coffre actif. Le fichier de données et les enveloppes v3 peuvent être séparés. Après rotation, le fichier v5 porte son en-tête. | Pas de base SQLite locale. Ne pas répliquer le répertoire ni remplacer les fichiers pendant une opération. |
| `store/rotation.rs`, `store/rotation/kit.rs` | Les changements de mot de passe, de kit ou de biométrie peuvent renouveler la clé de données. Le secours exige le code actif, son enveloppe et des données intactes. | La session Supabase ne peut retrouver cette clé. Voir [l’analyse de sécurité](securite-cloud.md). |
| `vault_view.rs`, `authorization.rs` | Projections sans le contenu des secrets, références HMAC liées à la session et à la position, autorisation par action et vérification de génération de verrouillage. | Ne pas sérialiser la vue IPC comme état à synchroniser. Un remplacement doit invalider les références et réponses en cours. |
| `system_lock.rs`, `secure_clipboard.rs`, `screen_protection.rs`, biométrie et remplissage natif | Fonctions propres au poste. L’inactivité, le verrouillage système et les tickets d’ouverture sont contrôlés localement. | Garder les préférences et autorisations sur le poste. Une opération réseau ne prolonge jamais le délai local. |
| `autofill.rs`, `autofill/channel.rs`, `browser-extension/service-worker.js` | Pont local v2 sur 127.0.0.1:32191. L’association dépend de la génération. Une modification par l’extension peut émettre `vault-changed` sans données. | `src/lib/externalVaultSync.js` recharge seulement une vue locale ouverte. Les futurs envois doivent aussi couvrir les mutations hors React. |
| `share.rs`, `share-server/`, `cloudflare-worker/`, `website/` | Partage temporaire séparé, clé dans le fragment du lien, durée limitée. Site statique et lecteur de partage distincts du bureau. | Ne pas ajouter de compte, de jeton ou de capacité de déchiffrement à ces produits. |
| `safe_fetch.rs`, `pq_tls.rs`, `breach.rs`, `two_factor.rs`, mises à jour | reqwest bloquant, rustls et aws-lc-rs. Les vérifications de fuites, icônes, annuaire et mises à jour ont déjà leurs propres flux. | Le mode local n’exige aucun appel Auth. Les flux préexistants gardent leurs propres règles. |

L’ancienne [revue du backend](architecture-backend.md) évoque un coffre intégralement transmis à la WebView. Le code actuel de `charger` retourne un `Snapshot` projeté. Les secrets individuels ont leurs opérations dédiées. L’entrée comporte désormais un champ `lineage` facultatif, mais les anciennes entrées peuvent en manquer et les opérations courantes utilisent encore catégorie, index et référence. Ces valeurs ne définissent pas une identité distribuée durable.

## Flux livré

```text
Fenêtre main
  LockScreen ── mot de passe maître / biométrie / secours ──► AppState ──► PasswordStore
      │                                                          │
      │                                                          └──► fichiers locaux
      └── CloudAccount ── commandes Tauri Cloud ──► cloud::Cloud
                                                       │
                                               file sérialisée Rust
                                                       │
                                               safe_fetch + pq_tls
                                                       │ HTTPS
                                                       ▼
                                           projet existant /auth/v1
```

Le bouton **Compte Cloud** est disponible à la création comme au déverrouillage. Les champs locaux sont effacés en changeant d’écran. Le formulaire de compte n’obtient ni état du coffre, ni fonction d’ouverture. Il ne rend à React qu’un état ou une erreur contrôlée. Le mot de passe du compte et le code de confirmation sont saisis dans la WebView puis transmis par IPC. Aucun jeton de session ou secret cryptographique du Cloud ne remonte à React.

Le module `src-tauri/src/cloud/` possède une file bornée et un seul traitement bloquant pour toutes les requêtes. Il ne détient aucun verrou du coffre. Une session reste en mémoire au verrouillage ou quand la fenêtre est masquée. Après **Quitter**, la reprise nécessite l’option explicite, le marqueur local, le trousseau et un renouvellement réussi avec le même compte. Le travail commence après l’initialisation de l’instance unique. L’absence de clé publiable désactive Auth. La lecture du statut est locale.

| Commande | Opération Supabase Auth |
| --- | --- |
| `statut_cloud` | Lecture de l’état Rust |
| `creer_compte_cloud` | POST `/signup`, confirmation obligatoire attendue |
| `confirmer_email_cloud` | POST `/verify`, type `signup`, adresse et code |
| `renvoyer_code_cloud` | POST `/resend`, type `signup` |
| `connecter_cloud` | POST `/token?grant_type=password` |
| `memoriser_session_cloud` | Action locale sans argument. Vérifier la sauvegarde du seul jeton de renouvellement avec son contexte. |
| Renouvellement interne | POST `/token?grant_type=refresh_token`, remplacement des deux jetons |
| `deconnecter_cloud` | Bloquer la reprise, effacer l’entrée native et tenter POST `/logout?scope=local` si un jeton d’accès reste disponible. Signaler toute impossibilité. |

Le contrat s’appuie sur la [spécification Auth](https://github.com/supabase/auth/blob/master/openapi.yaml) et les [sessions Supabase](https://supabase.com/docs/guides/auth/sessions). La [configuration](configuration-supabase.md) précise les prérequis, le futur flux PKCE et les limites des tests.

## Synchronisation proposée pour une phase ultérieure

**Décision à valider avant tout développement cryptographique.** Viser un instantané logique chiffré par coffre avec une clé de synchronisation indépendante des générations locales. Une ligne par propriétaire correspond au magasin unique actuel. Si plusieurs coffres indépendants par compte deviennent nécessaires, revoir le modèle avant la première écriture. Aucune clé de synchronisation n’est générée aujourd’hui.

1. Associer explicitement un compte et un coffre ouvert. Interdire toute association implicite au dernier compte connecté. Séparer les files locales par compte et coffre. Changer de compte ne doit jamais transférer une file en attente.
2. Capturer dans Rust les mutations durables, y compris import, restauration, purge et extension. Préparer un état portable limité aux catégories, accès, secrets TOTP, notes, favoris et étiquettes avec leurs couleurs, tous chiffrés. Décider séparément de la rétention de l’historique et de la corbeille. Prévoir des marqueurs de suppression pour empêcher une résurrection hors ligne.
3. Sceller avant tout envoi, associer cryptographiquement compte, identifiant de coffre, version de format, génération et révision parente. Ne soumettre au réseau qu’une copie chiffrée bornée, après libération des verrous. Conserver localement la progression de manière atomique. Une interruption doit laisser le coffre exploitable.
4. Prévoir un protocole d’écriture avec comparaison atomique de la révision attendue, autorisation d’appareil et identifiant d’opération idempotent. Sur divergence, conserver les deux versions chiffrées et demander une résolution après ouverture. Éviter tout écrasement par l’horodatage le plus récent. La première migration refuse toutes les écritures clientes.
5. Écouter en Rust le canal privé `clave:<uuid>`. Le signal vide déclenche une relecture autorisée. Renouveler l’authentification WebSocket et se réabonner après coupure. Vérifier aussi la révision au démarrage, au retour réseau et périodiquement, car les signaux peuvent se perdre ou arriver en double.
6. Verrouillé, ne pas déchiffrer ni appliquer une version. Après ouverture, contrôler identité, taille, authenticité, continuité et version, puis vérifier à nouveau la session locale avant publication atomique. Relire le résultat et conserver un retour local vérifié. Réutiliser ensuite l’événement local sans contenu.

Le fichier v4 seul ne fournit pas son enveloppe. Extraire ou supprimer une partie de l’en-tête v5 invalide l’authentification. Un export utilisateur ne contient pas tout l’état et sa fusion peut réintroduire des accès supprimés. Aucun de ces objets ne doit servir directement d’instantané Cloud.

## Nouveau poste et appareils

Une session Auth atteste l’accès au compte. Pour un nouvel appareil, prévoir une validation explicite depuis un poste autorisé et déverrouillé, avec vérification indépendante de l’identité de l’appareil. Créer sur le nouveau poste une protection locale indépendante. La perte de tous les postes reste un cas non résolu pour le Cloud. Le kit actuel restaure uniquement un ensemble local cohérent. Une voie de restauration distante demanderait une étude et un accord spécifiques.

La gestion future distinguera sessions Auth, appareils autorisés et droits sur les clés. Une révocation doit bloquer les prochains accès, retirer les enveloppes de l’appareil et renouveler le secret partagé pour les versions futures. Elle ne peut effacer les copies déjà reçues. Aucune table d’appareils ni interface de révocation distante n’a été créée à ce stade.

## Conception détaillée soumise à approbation

Tout ce qui suit constitue une proposition. Elle suppose un coffre associé par compte au départ, un serveur de stockage potentiellement malveillant, un service d’autorisation disponible pour faire respecter les droits et des clients dont l’intégrité est vérifiée. Le serveur peut mentir sur la fraîcheur ou la disponibilité des objets. Le chiffrement doit préserver le contenu même en cas de copie de la base. Un appareil déjà compromis pendant une ouverture peut connaître le clair.

### Séparer six responsabilités

| Fonction | Garantie attendue | Limite |
| --- | --- | --- |
| TLS | Authentifier l’hôte et protéger la connexion, y compris les échanges Auth. | La connexion se termine chez le fournisseur. |
| Auth | Identifier une session du compte confirmé. | Une connexion réussie n’enrôle aucun appareil. |
| Autorisation | Contrôler le registre, le rôle et la preuve de possession à chaque accès. | Un ancien JWT seul ne doit conférer aucun accès au coffre. |
| Chiffrement applicatif | Sceller les données en Rust avant de les confier au transport. | Un contenu authentique peut être ancien. |
| Gestion des clés | Définir les destinataires, les rotations et le remplacement d’un poste. | Le retrait ne rappelle aucune clé déjà distribuée. |
| Bout en bout | Seuls les postes approuvés peuvent retrouver le contenu. Ils vérifient indépendamment les destinataires et l’auteur de chaque version. | Les identifiants de routage, volumes, horaires et relations entre postes restent observables. |

### Hiérarchie et garde

| Matériel | Créateur et propriétaire | Protection et cycle |
| --- | --- | --- |
| DEK locale et enveloppes actuelles | Rust du poste, génération locale | Conserver maître, secours et biométrie avec leurs mécanismes actuels. Aucun export au Cloud. |
| Identité d’appareil | Chaque installation tire un identifiant aléatoire et crée localement deux paires indépendantes, signature et réception | Seules les clés publiques circulent. Protéger les privées derrière l’ouverture locale, avec protection matérielle si disponible et compatible. Un secret système utilisable seul au verrouillage ne doit pas suffire. |
| Autorité du registre | Premier administrateur sur A, puis administrateurs habilités par transitions signées | Épingler la racine sur chaque poste lors de l’association. Séparer droit de publier et droit d’administrer. Une modification du registre référence le précédent, son empreinte et son numéro. |
| Secret de synchronisation d’époque | Rust de l’administrateur déverrouillé, 32 octets aléatoires indépendants par coffre et rotation | Une enveloppe par destinataire actif. Aucun lien de dérivation avec Auth, le maître, le code de secours ou la DEK. Une époque désigne la période d’usage du même secret partagé. |
| Clé de contenu | Auteur, tirage indépendant pour chaque nouvelle opération | Un instantané par clé. Envelopper la clé sous une protection dédiée à l’opération et dérivée du secret d’époque. Conserver uniquement les chiffrés sur le serveur. |

**Choix de stockage local à arbitrer.** Une extension versionnée du document local chiffré permettrait de publier ensemble données, clés privées, base de fusion et progression. Elle exigerait une migration, le refus des anciens écrivains susceptibles d’ignorer ces champs et une politique de clonage. Un fichier compagnon chiffré évite de changer immédiatement le document, mais impose un journal de reprise et une nouvelle enveloppe à chaque changement de DEK. Deux renommages ne forment pas une transaction. Avant décision, simuler les coupures à chaque écriture et vérifier la reprise avec le seul kit actuel. Après restauration d’une copie sur un autre ordinateur, bloquer tout usage d’une identité clonée et exiger un nouvel enrôlement. Aucune des options n’est activée.

### Enrôlement, autorisation et retrait

1. **A initialise.** Vérifier compte et coffre ouvert, demander une association explicite, créer un identifiant de coffre indépendant du compte. Initialiser sous condition atomique d’absence. Une erreur de lecture ou un coffre déjà associé impose l’arrêt. A conserve l’empreinte du registre initial et de la première tête.
2. **B demande.** Après connexion, B génère ses propres clés et signe une demande limitée dans le temps. Lier projet, compte, coffre, rôle demandé, clés, suite, défis uniques des deux postes et expiration. Un état en attente ne donne accès ni à un instantané ni à une enveloppe. Aucun numéro de série ou nom réseau requis.
3. **A et B se vérifient.** Après réauthentification locale sur A, comparer hors du serveur, par exemple par lecture directe d’un QR, l’empreinte de la même transcription comprenant aussi les clés de A, la racine, la tête, le registre et l’époque. Refuser toute divergence, demande expirée ou rejouée. Exiger une action explicite sur A. Auth seul ne remplace jamais cette comparaison.
4. **A distribue.** Vérifier que A est encore administrateur. Étudier une enveloppe standard de type [HPKE](https://www.rfc-editor.org/rfc/rfc9180.html). Son mode de base seul ne prouve pas l’identité de l’émetteur. Signer le contexte, le destinataire, l’enveloppe et la version du registre. B vérifie toute la chaîne depuis la racine épinglée avant ouverture, puis confirme la possession par le protocole retenu. Publier l’activation conditionnellement à la version et au défi. Si l’enveloppe a déjà été remise, considérer B comme connaissant la clé même en cas d’abandon et renouveler l’époque avant les publications suivantes.
5. **B installe.** Créer ou ouvrir un coffre local indépendant. Si des données locales existent, présenter les deux ensembles pour rapprochement explicite, sans remplacement automatique. Contrôler la tête à l’aide de A avant de publier localement. Aucune copie de l’en-tête v5.
6. **Accès courant.** Exiger côté serveur un JWT validé, le propriétaire non anonyme, une session encore active liée au poste, son état, son rôle et une preuve récente signée couvrant action, cible, empreinte du corps et défi à usage unique. Réaliser cette vérification aussi pour les lectures, reçus, enveloppes, historiques et abonnements. Interdire les chemins directs concurrents. Le droit SELECT actuel par propriétaire est incompatible avec cette garantie. Les futurs contrôles serveur et leurs migrations exigent une revue séparée.
7. **Révocation.** Un autre administrateur authentifié signe le retrait du poste. Refuser le retrait involontaire de la dernière autorité. Sérialiser retrait et publication sur la même tête. Dès validation, refuser les accès du poste et geler les publications anciennes. Invalider les associations de session, demander la révocation Auth ciblée si disponible et couper les canaux concernés. Les droits Realtime étant mis en cache, basculer aussi le sujet privé sur une nouvelle génération inaccessible à l’ancien poste. Ne jamais compter sur l’expiration du JWT pour protéger une lecture.
8. **Rotation.** Un poste restant crée un nouveau secret indépendant, de nouvelles enveloppes pour les seuls survivants et un nouvel instantané complet sous une clé fraîche. Publier registre, époque, enveloppes et tête ensemble, sous condition de version. En cas d’interruption conserver le gel, jamais revenir à l’ancienne autorisation. Les postes légitimes hors ligne récupèrent leur enveloppe puis réexaminent les modifications locales. Une rotation locale du maître ou de la biométrie ne requiert normalement qu’une nouvelle protection locale.
9. **Retour du poste retiré.** Contrôler ses droits avant tout téléchargement ou publication. Un refus vérifié arrête la file Cloud et le canal, retire la session et les clés Cloud accessibles au client coopératif. Conserver les changements locaux pour une sauvegarde indépendante. Ne jamais effacer le coffre ni déduire une révocation d’une panne réseau. Une réinstallation impose une nouvelle identité. Un poste hors ligne conserve ce qu’il sait déjà. Après compromission, renouveler également les secrets des services concernés.

### Du coffre ouvert au paquet et retour

1. Sous verrou local, capturer l’état logique, sa génération de modification et l’autorisation. Libérer le verrou avant le réseau. Garder chiffrés noms, identifiants, notes, TOTP, historique retenu, métadonnées de fusion et suppressions. Exclure les données de l’extension, caches, biométrie, kit et préférences. Effacer les copies de travail au verrouillage et rejeter les résultats tardifs.
2. Définir un encodage canonique versionné. Authentifier comme données associées projet, compte, coffre, format, suite, époque, version et empreinte du registre, auteur, opération aléatoire, révision prévue et empreinte du parent. L’initialisation utilise un parent vide explicite. Signer un manifeste couvrant ce contexte, l’enveloppe de contenu et le chiffré intégral. Le serveur ne peut modifier le numéro prévu sans invalider la signature.
3. Candidat à revoir avant toute implémentation, AES-256-GCM sous une clé de contenu à usage unique, puis protection distincte pour son enveloppe, par exemple avec [HKDF](https://www.rfc-editor.org/rfc/rfc5869.html) et un domaine propre à l’usage, l’auteur, l’époque et l’opération. Imposer l’unicité des nonces sous chaque clé, y compris après clonage et reprise. Une retransmission renvoie strictement les octets déjà scellés. Un changement impose une nouvelle opération et de nouvelles clés. Fixer suites, bornes de taille et quotas après mesures et revue indépendante.
4. Au retour, limiter la taille avant allocation, vérifier le schéma extérieur, la chaîne du registre, le rôle de l’auteur à la révision considérée, la signature, le parent, le contexte et l’époque. Ouvrir l’enveloppe et authentifier le contenu avant décodage métier. Rejeter les versions inconnues, doublons d’identifiants et références incohérentes. En cas d’erreur isoler le paquet et conserver le dernier état valide.
5. Épingler durablement numéro **et** empreinte de tête. Une régression ou deux empreintes différentes pour le même numéro bloquent la publication. Comparer les têtes entre postes par canal indépendant. Un serveur peut maintenir deux historiques séparés ou masquer une mise à jour. Sans témoin externe récent, un poste neuf ne peut prouver la fraîcheur.

### Secours d’un poste de remplacement

Avec un poste restant, suivre l’enrôlement normal puis restaurer la tête authentifiée. Avec une copie locale cohérente, utiliser le kit unique pour récupérer localement et réautoriser séparément l’installation. Le PDF ne contient ni données ni clé de synchronisation. Après perte de tous les postes, conserver par défaut une reprise limitée aux sauvegardes indépendantes. Une éventuelle enveloppe de reprise Cloud protégée par le **même code unique** exigerait un choix explicite sur le kit faisant autorité, un domaine indépendant, une ancre de confiance, une rotation lors du remplacement du kit et un renouvellement du registre après reprise. Cette variante change les conséquences de la perte du PDF et reste hors périmètre. Aucun code supplémentaire.

### Révisions, conflits et reprise hors ligne

La filiation `lineage` de 16 octets est créée lors des ajouts et imports et préservée par les modifications ordinaires. La normalisation peut la créer tardivement. Une importation de sauvegarde peut la remplacer. Les catégories et étiquettes ont des noms modifiables. Les indices et références HMAC changent selon la position ou la session. Les dates locales en secondes et l’historique ne prouvent aucun ordre causal. `last_accessed` peut changer seul. La corbeille disparaît après 30 jours ou purge explicite.

**Base et journal.** À l’association initiale, attribuer une seule fois des identifiants stables aux objets manquants et vérifier l’unicité des filiations avant réutilisation. Distinguer renommage et suppression suivie de création. Préserver une base commune authentifiée, un numéro de modification locale et un journal chiffré durable. Chaque opération référence son objet, sa version de départ, son identifiant unique, le type et le résultat. Inclure les mutations Rust hors interface. Lier journal et état à la même publication locale récupérable. Aucune publication si la base est incertaine.

**Serveur.** Prévoir des révisions immuables, une tête par coffre, un registre et des reçus. En transaction, vérifier d’abord les droits actuels, puis chercher le reçu par coffre, appareil et opération. À empreinte identique rendre le reçu existant, sinon refuser la réutilisation. Comparer et avancer atomiquement la tête si le parent attendu correspond encore et que la révision vaut la précédente plus un. Écrire nouvelle version, reçu et tête ensemble. Lors d’une première création concurrente, un seul parent vide peut gagner. Sur échec de comparaison relire et recalculer la fusion. Ne pas utiliser un upsert inconditionnel.

**Fusion à trois versions.** Comparer pour chaque objet la base, la version locale et la version reçue. Le temps sert uniquement à l’affichage. La première version proposée conserve des conflits au niveau de la fiche entière pour éviter les associations involontaires entre site, compte et secret.

| Situation | Résultat requis |
| --- | --- |
| Créations distinctes ou éditions sur objets différents | Conserver les deux, sans dédoublonnage par nom. Deux créations divergentes sous le même identifiant produisent un conflit. |
| Une seule branche modifiée, ou résultat identique | Reprendre la modification unique ou dédupliquer le résultat commun. |
| Éditions concurrentes du même accès | Conserver les deux versions chiffrées et leur origine. Suspendre remplissage et copie automatique. Après ouverture, afficher les différences dans la fiche de droite, secrets masqués. Proposer version locale, version distante ou conservation des deux avec un nouvel identifiant. Enregistrer un choix explicite lié aux deux origines. |
| Suppression et édition concurrentes | Garder la fiche masquée et la variante chiffrée en conflit. Proposer restauration explicite ou confirmation de suppression. Ne jamais ressusciter une entrée par absence de marqueur. |
| Suppression ordinaire | Publier un marqueur chiffré avec identifiant et version causale, distinct de la corbeille. Le conserver jusqu’aux accusés des postes actifs ou à une limite imposant une nouvelle base. Un conflit non résolu ne doit pas être purgé en silence. |
| Longue absence ou base purgée | Vérifier les droits, avancer de registre et d’époque, récupérer une base complète vérifiée. Si l’ancêtre manque, conserver les deux ensembles et demander un rapprochement contrôlé avant toute écriture. |
| Coupure, réponse perdue ou doublon | Conserver le paquet chiffré en attente. Consulter le reçu avant renvoi. Si l’application locale a été interrompue, repartir du dernier état vérifié. |

**Validation locale.** Recontrôler au dernier moment compte, coffre, état d’ouverture, époque, tête et compteur de mutation locale. Recalculer si une modification est intervenue. Écrire, synchroniser, relire et vérifier le candidat avant publication atomique. Avancer le curseur seulement après validation durable, invalider les références et conserver un retour local vérifié. Une restauration intentionnelle constitue une nouvelle révision.

**Rattrapage.** Realtime transporte uniquement un indice vide. Relire la tête au démarrage, après ouverture, renouvellement, réabonnement, veille, retour réseau et périodiquement avec temporisation variable. Les doublons sont sans effet. Prévoir des limites de taille spécifiques au réseau et mesurer les coûts avant d’envisager un découpage.

Les [six simulations](../tests/unit/cloudProtocolModel.test.js) vérifient des décisions de fusion, d’idempotence et de gel. Elles ne valident ni la cryptographie, ni des transactions PostgreSQL concurrentes, ni la persistance distribuée. Avant ouverture des écritures, éprouver deux clients isolés, coupures à chaque étape, concurrence avec retrait, corruption, rejeu, réinstallation, migrations et rétention.
