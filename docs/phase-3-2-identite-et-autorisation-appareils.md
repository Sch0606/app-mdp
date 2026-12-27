# Clave Cloud — Phase 3.2 · Identité et autorisation des appareils

**25 décembre 2026 · Phase 3.2 terminée pour les fondations locales testées sous Windows.** Clave prépare maintenant une identité d’installation après l’ouverture confirmée du coffre. Le registre et les échanges cryptographiques sont exécutés dans un banc local. L’application ne publie aucun appareil et ne synchronise aucun coffre. La note de cadrage antérieure reste en annexe.

| Portée | Résultat |
| --- | --- |
| Intégré au bureau | Création ou contrôle de l’identité après ouverture locale, protection native des clés privées, refus d’une identité incomplète. Aucun droit de synchronisation accordé à cette occasion. |
| Implémenté en Rust et exercé en simulation | Registre signé sur fichier temporaire, rôles, demande à usage unique, refus, double preuve de possession, confirmation, distribution, renommage, révocation, rotation et reprise. Les calculs cryptographiques sont réels. |
| À développer après validation | Interface d’appairage, vérification humaine et réauthentification de l’administrateur, registre distant, droits serveur, transport et chiffrement des publications, reprise après perte totale. |

## 1. Point de départ et compatibilité

Le [rapport de migration v6](phase-3-1-migration-coffre-v6.md) remplace l’état provisoire de l’annexe pour les travaux de phase 3.1. La v6 distingue l’espace causal, l’auteur local et la génération de la clé de données. Aucun de ces identifiants ne prouve la possession d’une clé d’appareil. Le nouveau registre utilise un contexte indépendant composé du projet, du compte et du coffre logique. Les tests injectent ces trois identifiants. Le futur raccordement devra associer explicitement cet espace au coffre ouvert.

Le [modèle de phase 2](architecture-cloud-clave.md) et [l’audit préparatoire](audit-preparation-phase-3-synchronisation.md) séparent l’identité, l’autorité du registre, le secret d’époque et les clés de contenu. Cette séparation est conservée. Le format v6, la DEK locale, le mot de passe maître, AES‑256‑GCM, Argon2id v19 (65 536 Kio, 3 passes, parallélisme 4), la biométrie, l’Historique et la Corbeille n’ont pas été modifiés. Les sauvegardes et les migrations ne contiennent pas l’identité d’installation.

[CloudSecurity.jsx](../src/components/cloud/CloudSecurity.jsx) liste les facteurs TOTP. Les commandes de gestion de ces facteurs, la récupération par OTP et TOTP et la session persistante conservent leur rôle. Aucune liste simulée n’a été ajoutée à React. Le futur écran devra distinguer les facteurs de connexion des installations autorisées sur un coffre, avec des commandes et une projection publique dédiées.

## 2. Identité et cycle de vie

Dans [signaler_activite](../src-tauri/src/lib.rs), seule la confirmation réussie du ticket d’ouverture déclenche la [préparation](../src-tauri/src/cloud/devices.rs). Un événement de souris, une connexion Auth ou la simple consultation du statut du compte ne la déclenchent pas. Rust exécute les opérations bloquantes en arrière-plan après avoir libéré le verrou du coffre. La session et son époque de verrouillage sont revérifiées. Aucun changement de contrat côté React.

[Device::load](../src-tauri/src/cloud/devices/identity.rs) sérialise les créations avec un verrou de fichier. Il génère un identifiant aléatoire de 128 bits une seule fois par profil local d’application. Le marqueur public signé `device-v1.json` contient cet identifiant et les deux clés publiques. Le verrou `device-v1.lock` ne contient aucun secret. La famille du système, le nom choisi et le rôle sont des métadonnées du registre. Le renommage signé conserve les deux clés et l’identifiant. Aucun nom réseau, numéro de série ou identifiant matériel n’est requis.

| Situation | Comportement |
| --- | --- |
| Réouverture, deux éléments conservés | Vérification de la signature du marqueur, relecture native, comparaison des clés et essai d’encapsulation. |
| Marqueur présent, élément natif manquant, incohérent ou inaccessible | Refus de l’identité. Aucune régénération silencieuse. Le coffre local reste utilisable. Nouvelle tentative à la prochaine ouverture confirmée. |
| Marqueur absent après réinstallation | Création d’une nouvelle identité sans droit. Un ancien élément isolé du trousseau ne prouve pas une continuité. |
| Réinstallation conservant les deux éléments | Réutilisation possible si toutes les vérifications réussissent. Une copie du dossier seule sur un poste sans les clés privées échoue. |

Le retrait d’une ancienne identité et le nouvel enrôlement devront être explicites. Le bureau ne permet pas encore de réparer un marqueur ou de remplacer une identité perdue.

## 3. Génération et protection des clés

Le [module cryptographique](../src-tauri/src/cloud/devices/crypto.rs) utilise directement `aws-lc-rs` 1.19.0, déjà verrouillée pour rustls. Cette dépendance directe donne accès aux opérations de signature et d’encapsulation. Aucun nouveau fournisseur téléchargé. Les autres bibliothèques employées étaient déjà présentes.

| Élément | Génération et usage |
| --- | --- |
| Signature | ECDSA P‑256 avec SHA‑256, signature fixe de 64 octets. Signe le marqueur, les transitions, le défi et la réponse dans des domaines distincts. |
| Réception | ML‑KEM‑768. Une nouvelle encapsulation pour chaque destinataire et chaque envoi. La clé privée sert à décapsuler. La signature demeure classique, aucune garantie post-quantique globale. |
| Défi et secret de synchronisation | Tirages indépendants de 32 octets via le générateur du système. Aucun lien avec un secret Auth, le maître, la DEK ou le kit. |
| Chiffrement d’une enveloppe | HKDF‑SHA‑256 sur le secret partagé de l’encapsulation, avec le contexte comme information de dérivation. AES‑256‑GCM avec nonce aléatoire de 12 octets, clé à usage unique et contexte authentifié. |

Les deux clés privées sont regroupées dans une seule cible native `device.v1.<id>`, distincte du préfixe de session `v1.`. Le bloc binaire contient la clé privée ML‑KEM suivie de la clé privée de signature en PKCS#8. Une relecture comparée précède la publication du marqueur sans écrasement. Une erreur de vérification avant publication entraîne une tentative de nettoyage de la seule cible neuve. Un arrêt brutal entre l’écriture native et la publication peut laisser une cible orpheline.

Les clés restent en Rust. Les tampons privés applicatifs utilisent `Zeroizing`. Les types de clés ne dérivent ni `Debug` ni `Serialize`. La préparation rend uniquement `()` et produit au plus un message fixe d’indisponibilité. Aucune commande IPC supplémentaire ni cache global de clés privées. Les tests de non-divulgation ne prouvent pas l’effacement de toutes les copies internes du système ou des bibliothèques.

## 4. Adaptateurs de stockage natif

| Adaptateur existant | Comportement inspecté | Validation de cette phase |
| --- | --- | --- |
| [Windows Credential Manager](../src-tauri/src/cloud/storage/windows.rs) | Cible générique locale à la machine, taille limitée à 2 560 octets, contrôle de persistance et effacement du tampon natif lu. | Écriture, relecture, suppression et constat d’absence sur des cibles synthétiques. |
| [macOS Keychain](../src-tauri/src/cloud/storage/macos.rs) | Trousseau de protection des données, synchronisation désactivée, accès déverrouillé sur ce seul appareil. | Inspection du code. Compilation, signature et essai sur Mac à effectuer. |
| [Linux Secret Service](../src-tauri/src/cloud/storage/linux.rs) | Session chiffrée, collection et élément déverrouillés requis, refus des doublons. Type binaire pour `device.`, JSON conservé pour les sessions. | Inspection du code. Compilation et tests avec plusieurs services de trousseau à effectuer. |

L’ouverture du coffre conditionne l’utilisation par le bureau. La protection au repos repose ici sur le trousseau. Il n’existe pas encore de seconde protection cryptographique sous le coffre ouvert ni de garantie matérielle de non-exportation. Un processus capable de lire le trousseau et de copier le profil n’est pas couvert. Avant toute distribution réelle, traiter cette menace et la reprotection lors des rotations locales sans modifier implicitement la v6.

## 5. Registre, enregistrement et preuve de possession

Le [registre](../src-tauri/src/cloud/devices/registry.rs) expose le trait `Registry` avec lecture et ajout conditionnel. `LocalRegistry` relit un journal temporaire sous verrou pour écrire. Chaque transition signée couvre le contexte, l’empreinte et le numéro du parent, la date, l’acteur, l’époque, l’action et l’empreinte éventuelle des enveloppes. Les structures ordonnées et les domaines versionnés définissent les octets signés avec serde_json. Ce format interne doit faire l’objet de vecteurs d’interopérabilité avant utilisation par un autre langage.

Le [client Rust](../src-tauri/src/cloud/devices/protocol.rs) vérifie la chaîne, les pouvoirs à chaque étape et le dernier point de contrôle mémorisé par appareil et par contexte. L’ancre initiale du candidat est fournie séparément dans le banc. Une tête en recul ou divergente au point déjà observé est refusée. Le témoin est conservé par l’adaptateur de stockage simulé lors des redémarrages. L’absence de témoin ne suffit pas pour lire un registre existant.

| État | Condition et droits |
| --- | --- |
| Non enregistré | Aucune entrée active, refus explicite ou délai dépassé. Une nouvelle demande est possible. |
| En attente | Demande signée par le candidat avec les deux clés publiques, un aléa de 32 octets, un nom, une plateforme et le rôle demandé. Aucune enveloppe de synchronisation pour lui. |
| Autorisé | Premier administrateur d’un registre neuf ou admission confirmée. Un membre peut ouvrir son enveloppe et changer son nom. Seul un administrateur peut gérer les autres appareils. |
| Révoqué | Identité conservée avec la date de retrait. Aucun nouveau droit avec le même identifiant ou les mêmes clés dans ce registre. |

Les dates d’enregistrement, d’autorisation et de retrait ainsi que la première génération autorisée se déduisent du journal. Les clés d’identité sont immuables pour une inscription. Un remplacement exige retrait et nouvelle identité. Le renouvellement des clés de synchronisation est indépendant.

## 6. Autorisation et comparaison hors bande

1. A initialise volontairement le registre vide avec sa signature et sa première enveloppe. B vérifie le point de départ transmis indépendamment et signe sa demande. Le registre vérifie la signature, le format des clés, les collisions et la tête attendue.
2. La demande expire au bout de 300 secondes, borne exclue. Le banc injecte l’heure. Un refus signé consomme la demande. Une demande déjà ajoutée ne peut plus être ajoutée sur son ancien parent.
3. A chiffre un défi indépendant pour B et le signe. B vérifie l’administrateur et le contexte, décapsule puis signe une réponse contenant le condensat du défi. A vérifie la réponse, sa propre valeur attendue, les deux identités, le rôle confirmé et l’empreinte comparée. Une nouvelle tête invalide l’échange en cours.
4. A prépare ensuite les enveloppes. L’admission signée et le lot vérifié sont publiés ensemble. B ne peut ouvrir sa clé par le client qu’après validation de cette transition. La comparaison humaine, les appareils physiques et la réauthentification du poste A sont simulés ou restent à raccorder.

| Moyen envisagé | Appréciation |
| --- | --- |
| QR affiché directement sur le poste de confiance | Recommandé pour le point de départ puis la comparaison. Encoder uniquement version, contexte et empreinte publique de l’échange. Ne jamais inclure le secret du défi, les clés privées ou le secret d’époque. |
| Comparaison manuelle d’une empreinte longue, groupée sur les deux écrans | Solution de repli adaptée aux ordinateurs sans caméra, avec davantage de risque d’erreur humaine. |
| Code court saisi ou transmis seul | Insuffisant pour ce protocole. Une variante nécessiterait un protocole d’appairage adapté, des limites d’essais et une revue spécifique. Les OTP et TOTP restent réservés au compte. |

Aucun lecteur QR ni générateur de code supplémentaire n’a été ajouté.

## 7. Distribution, révocation et rotation

La phase 2 prévoyait un secret aléatoire par époque, une enveloppe par appareil et, à terme, une clé de contenu indépendante par publication. Les deux premiers éléments sont exercés localement. Un transfert direct seul empêcherait un destinataire absent de récupérer sa rotation. Distribuer chaque clé de contenu à chaque écriture multiplierait les enveloppes. HPKE reste un candidat d’interopérabilité. Le banc utilise les opérations ML‑KEM, HKDF et AES‑GCM disponibles localement et une signature du lot. Il ne revendique pas de conformité HPKE.

Le contexte authentifié inclut la suite, l’usage, le projet, le compte, le coffre, le parent, la transition et son auteur, l’époque, le destinataire et ses clés, l’encapsulation et le nonce. Le lot complet est ordonné par identifiant et son empreinte est signée. Une substitution, un changement de destinataire, d’usage ou de génération échoue. Le registre conserve seulement le lot courant et les anciennes empreintes.

Après les deux preuves, l’admission crée de nouvelles enveloppes pour le secret de la génération courante. Une révocation exige un administrateur actif différent de la cible. Elle retire les demandes en attente, conserve la trace de retrait, augmente l’époque et crée un secret indépendant réservé aux survivants. Le fichier temporaire est synchronisé et remplacé sous verrou. Un appareil absent peut reprendre sur la nouvelle tête. En cas d’erreur de publication, relire et vérifier l’état avant de conclure au retrait. Si la publication n’a pas eu lieu, l’ancien état reste actif.

**La révocation ne peut pas effacer à distance ce que le poste a déjà obtenu.** Il peut avoir conservé des données déchiffrées, des captures, ses anciennes clés et les chiffrés correspondants. La rotation protège les futures données une fois la coupure effective et les nouveaux contenus protégés exclusivement sous la nouvelle génération. En cas de compromission, renouveler aussi les secrets des services concernés.

## 8. Perte des appareils

- Avec un administrateur disponible, retirer le poste perdu et enrôler une nouvelle identité. Un membre seul ne peut pas s’attribuer l’administration.
- Sans administrateur, l’accès au compte par OTP et TOTP ne reconstitue aucune clé d’appareil. Sans aucun poste autorisé, le registre seul ne permet pas de retrouver le secret d’époque.
- Une copie locale complète et cohérente peut être ouverte avec le maître ou le code unique de récupération de 160 bits et son enveloppe correspondante. Le PDF seul ne contient ni le coffre ni la clé de synchronisation. Après restauration, un nouveau départ de confiance devra être explicite et préserver les originaux.
- Une éventuelle enveloppe de récupération distante exigerait une décision séparée sur la racine de confiance, les rotations du kit et les conséquences de la perte du document. Aucune extension du kit, aucun deuxième code, aucune modification de la récupération actuelle.

## 9. Simulations locales et couverture

Les [tests Rust](../src-tauri/src/cloud/devices/tests.rs) utilisent les mêmes fonctions de génération, de vérification et de chiffrement que le service. Chaque machine a son répertoire, son trousseau simulé en mémoire et ses propres clés éphémères de test. Le registre partagé est un fichier temporaire distinct. Le scénario principal crée trois coffres v6 fictifs, les verrouille et les rouvre. Les clients de simulation représentent des sessions ouvertes. Les tests reconstruisent les objets et relisent les fichiers en conservant le contenu des trousseaux simulés. Cela n’équivaut pas au redémarrage de trois systèmes d’exploitation.

| Scénarios demandés | Résultat observé |
| --- | --- |
| 1 à 3, 13 et 20 | A crée le registre, B et C ont des identités distinctes. Les trois identifiants survivent à la réouverture. Le renommage conserve les clés publiques. |
| 4 à 7 et 12 | Enregistrement, attente sans accès, refus, nouvelle demande, approbation par une autorité, refus du rejeu et contrôle à la limite des 300 secondes. |
| 8 à 10 | Signature erronée, identifiant repris, rôle ou métadonnées substitués, clé tronquée, clé privée de réception étrangère, preuve ou empreinte incorrecte. |
| 11 | Altération du chiffré, de l’encapsulation, du journal et du lot. Refus des substitutions de projet, compte, coffre, usage, destinataire et génération. |
| 14 à 17 | C retire B pendant l’absence du poste A. Époque 2, deux enveloppes, secret différent de l’ancien, identique pour A et C. B ne peut plus lire la clé, se réinscrire sous la même identité, renommer ni administrer. Une ancienne copie signée est rejetée après observation du retrait. |
| 18 et 19 | Perte du trousseau d’une installation puis de toutes les autorités. Un nouvel appareil, même muni de la tête publique, ne peut s’autoriser seul ni ouvrir la clé. |
| Cas supplémentaires | Deux ouvertures simultanées, deux demandes concurrentes sur le même parent, échec de relecture native, retour d’erreur avant ou après publication, invalidation d’un défi après révocation et refus du retrait de soi-même. |

Les contrôles recherchent des fragments de secrets synthétiques bruts et encodés en base64, hexadécimal et JSON dans les fichiers publics. Les [tests de séparation](../tests/unit/deviceIdentity.test.js) vérifient les frontières IPC, l’absence de journalisation dans les modules sensibles et l’absence de dépendance au transport. Ces contrôles ciblés ne sont ni une capture exhaustive des journaux système ni un audit indépendant.

## 10. Validations exécutées sous Windows

Les compilations Cargo ont utilisé une copie temporaire à chemin court, sans configuration Cloud active et avec le réseau de Cargo désactivé. Les empreintes SHA‑256 des 80 fichiers de compilation copiés, y compris sources, manifestes, configuration et ressources, correspondent au dépôt. L’interface et les sorties de Playwright ont été produites en répertoires temporaires. Les tests ont utilisé le Chromium déjà installé avec la résolution des hôtes externes bloquée et un serveur sur la boucle locale. Les appels Tauri des tests de navigateur sont simulés.

| Contrôle | Résultat observé |
| --- | --- |
| `pnpm check --offline --locked --quiet -- --test-threads=6` | 304 réussis, 0 échec, 6 ignorés par défaut. Les 11 nouveaux tests automatiques locaux sont inclus. |
| Essais natifs hors suite par défaut | `native_isolated_device_round_trip` et `cloud::storage::tests::native_round_trip` exécutés séparément sur Windows, tous deux réussis. Chaque essai supprime sa propre cible aléatoire et vérifie son absence. |
| `cargo build --offline --locked` | Compilation de développement réussie, avec avertissements préexistants sur du code sans appelant dans le magasin. |
| `pnpm test:unit` | 118 réussis sur 118, dont 2 contrôles supplémentaires. |
| `python -B tests/test_tauri_static_app.py` | 9 réussis sur 9. |
| `pnpm web:build` | Réussite, avertissement Vite sur les fragments supérieurs à 500 Ko après minification. |
| `pnpm test:e2e` | 170 réussis sur 170 en 4,2 minutes, quatre processus de test, aucune relance automatique. |
| Formatage | `rustfmt --edition 2021 --check src-tauri/src/cloud/devices.rs` réussi, contrôle des espaces du diff ciblé réussi. |

Le premier lancement de Playwright ne trouvait pas Chromium dans le profil isolé. Un autre démarrage d’aperçu Vite a rencontré le verrou du premier. La suite complète a été relancée avec le navigateur installé et un serveur HTTP local séparé. Le premier filtrage Rust a repris un ancien binaire et sélectionné zéro test. Une recompilation forcée **dans la copie temporaire** a permis de vérifier l’inclusion des nouvelles sources. Seules les exécutions ayant réellement sélectionné les tests sont comptées.

Pour rejouer les simulations sans trousseau réel, utiliser `pnpm check --offline --locked --lib cloud::devices`. Les tests natifs ignorés par défaut nécessitent une sélection individuelle par nom exact sur un profil de validation. Le lanceur `pnpm tauri dev` est inchangé. Il n’a pas été lancé sur le profil utilisateur, car il peut rétablir une véritable session Cloud.

## 11. Limites et décisions avant déploiement

- **Confiance.** Une signature établit l’origine d’une version. Un stockage hostile peut cacher une révocation à un poste qui ne l’a jamais vue, présenter deux branches ou retenir un lot déjà préparé. L’effacement simultané des témoins et de l’historique n’est pas détectable localement. Un poste autorisé compromis peut divulguer le clair. Définir les témoins indépendants, le comportement en cas de doute et la gestion du clonage.
- **Temps et concurrence.** L’horloge est contrôlée par le banc. Prévoir une heure d’autorité pour les délais, sérialiser les avancées de témoin sur chaque poste et obtenir des garanties transactionnelles côté service. Les interruptions simulées encadrent la publication et ne reproduisent pas une perte d’alimentation. Une enveloppe déjà transmise doit être considérée comme divulguée en cas d’activation incertaine. Le service distant devra geler les publications et imposer une rotation si nécessaire.
- **Capacité.** Le prototype limite le journal à 8 Mio, 1 024 transitions et 64 identités simultanément conservées, y compris les révocations. Il rejoue la chaîne à la lecture. Définir quotas, limitation des demandes, conservation, compactage avec preuves et minimisation des métadonnées avant ouverture. Le nom choisi peut être identifiant et reste visible dans le registre local de test.
- **Qualification.** Faire revoir la suite, les usages, l’encodage, les vecteurs, les protections au repos et les scénarios de compromission. Tester les trois trousseaux après redémarrage système, session verrouillée, suppression et réinstallation. Il reste à qualifier macOS et Linux, le parcours physique entre plusieurs ordinateurs, la WebView et la biométrie. Aucun installateur produit.
- **Réserves de phase 3.1.** Les filiations ambiguës des anciennes fiches peuvent faire refuser une migration. L’intégrité historique de la v4 et la continuité d’une copie intégrale de profil ont les limites déjà documentées. Les très grands coffres, le disque plein, les pannes matérielles, les coupures réelles et les systèmes de fichiers réseau restent à mesurer. Les archives conservent leurs anciens moyens d’accès.

Les choix à approuver séparément avant utilisation réelle concernent le modèle administrateur/membre et la succession de la dernière autorité, la comparaison indépendante et la réauthentification, la suite et le format interopérable, la protection liée au déverrouillage local, la politique de reprise après perte totale et la frontière de confiance du futur service. Aucun changement de format v6 ni du kit n’est requis pour ces simulations.

## 12. Prochaine étape proposée, sans exécution

Préparer pour validation séparée le contrat du registre distant et son infrastructure. Définir la liaison entre session vérifiée, propriétaire, appareil, rôle et coffre. Exiger une preuve fraîche liée à chaque opération et au corps de la requête. Prévoir l’ajout conditionnel des transitions, les enveloppes par destinataire, les reçus idempotents, la révocation ordonnée avec les écritures et le renouvellement des canaux privés. Fermer les accès directs contournant ces contrôles. Étudier l’instantané logique chiffré avec clé de contenu fraîche et la rotation atomique incluant les nouvelles données.

**Phase 3.3 non commencée.** Aucun appel à Supabase. Aucune migration appliquée, aucune modification de table, de règle RLS ou de publication Realtime, aucune action sur Resend ou Cloudflare. Le projet `app-mdpClave` en `eu-west-1` est resté hors du périmètre d’exécution. Aucun commit ni push.

---

<details>
<summary>Annexe historique — note locale antérieure à l’autorisation de la phase 3.2</summary>

**25 décembre 2026 · Phase non commencée.** Ce document consigne la décision de passage. La [phase 3.1](phase-3-1-finalisation-fusion-persistante.md) ne garantit pas la récupération des conflits ouverts après fermeture. Il faut d’abord approuver le stockage, l’implémenter et vérifier sa reprise.

## État vérifié à la frontière entre les phases

| Domaine | Existant et portée |
| --- | --- |
| Identité et clés privées | Les identifiants de fiches et les références de session identifient des données locales. Les numéros des branches de fusion n’authentifient aucune installation. Aucune paire de clés d’appareil créée. |
| Stockage natif | Les adaptateurs de session décrits dans le [rapport de phase 2](phase-2-cloud-report.md) conservent leur rôle. Aucune clé privée d’installation n’y a été ajoutée. Aucune qualification physique des trousseaux Windows, macOS ou Linux effectuée ici. |
| Enregistrement et autorisation | Les facteurs TOTP du compte restent distincts des droits d’accès cryptographiques à un coffre. Aucun registre local ou distant de ces droits n’a été créé. |
| Révocation, distribution et rotation | Aucun secret de synchronisation distribué ni renouvelé. La rotation locale du coffre conserve son rôle. Une future révocation ne pourra pas effacer les données déjà obtenues par un ancien appareil. |
| Simulations et essais | Zéro scénario d’enrôlement, d’usurpation, de révocation ou de rotation de synchronisation exécuté au titre de la phase 3.2. Les essais de fusion de la phase 3.1 utilisent des branches fictives. |
| Supabase | Aucun raccordement. Les questions de registre, de droits par appareil, de distribution de clés et de révocation recensées dans l’[audit préparatoire](audit-preparation-phase-3-synchronisation.md) restent ouvertes. Aucun changement de tables, de politiques, de publication ou de configuration. |

## Décision préalable

La décision demandée à ce stade concerne le format local de la phase 3.1. Elle n’autorise ni l’adoption d’un protocole cryptographique pour les appareils ni un déploiement. La conception, la comparaison des options, l’examen des adaptateurs natifs pour ce nouvel usage et les seize scénarios d’appareils restent à réaliser après la validation de la phase 3.1.

La phase 3.3 reste suspendue à ces deux validations.

</details>
