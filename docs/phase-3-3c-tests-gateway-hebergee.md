# Clave Cloud 3.3C.1 — Résultats des tests de la passerelle

**26 décembre 2026. La version 1 de `clave-gateway` est active sur Supabase.** Le [déploiement contrôlé](phase-3-3c-deploiement-edge-gateway.md) a été suivi de 12 appels HTTP réels, dont deux sondes PostgreSQL réussies. Aucun compte de test, aucune session utilisateur et aucun appareil réel n’ont servi à la recette.

## Vérifications réellement effectuées sur Supabase

| Contrôle sur `bpedafhgfqaqunldmoxi` | Résultat |
|---|---|
| Projet et organisation | `app-mdpClave`, actif, Free, `eu-west-1`, PostgreSQL 17.12 |
| Historique, texte et catalogue | 3 migrations initiales, puis 4. La dernière, `20261226195830`, correspond aux 58 instructions du fichier audité. Les 27 objets comparés concordent avec PostgreSQL 17.12 local |
| Fonctions SQL | 18 fonctions internes, 9 signatures exécutables par le vérificateur. Contrôles de session, d’origine, d’inspection, de verrouillage et de consommation présents. Aucune exécution directe de `registry_append` par le vérificateur |
| Privilèges et RLS | 9 tables sur 9 avec RLS activée et forcée. Lecture non anonyme limitée au propriétaire, aucune permission directe d’écriture du coffre pour les six rôles contrôlés hors propriétaire |
| Inscriptions et résidus | Déclencheur `clave_device_origin` actif. Zéro utilisateur, session, coffre, tête, origine, appareil, entrée, enveloppe, demande et défi après les tests. Les 14 références en cascade sont validées |
| HTTP public Auth, `GET /auth/v1/.well-known/jwks.json` | Le relevé antérieur 3.3C a identifié une clé publique ES256. Aucun JWT de compte demandé ni validé |
| Conseiller de sécurité Supabase | 0 alerte renvoyée après migration. Ce contrôle ne qualifie pas les opérations métier |
| Inventaire et sources | Une fonction, `clave-gateway`, `ACTIVE`, version 1, `verify_jwt=true`. Trois fichiers distants identiques aux sources locales. Le point d’entrée est `index.ts` |
| Variables | Les quatre noms attendus apparaissent dans le nouvel inventaire après publication. Connexion réelle confirmée par la sonde |

## Essais HTTP sur la version hébergée

Appels HTTPS directs à `https://bpedafhgfqaqunldmoxi.supabase.co/functions/v1/clave-gateway`, sans redirection, de 21 h 07 min 17 s à 21 h 08 min 20 s UTC. Les appels avec clé utilisent uniquement une clé publiable du projet dans `apikey`. Aucun JWT valide, ancien jeton, identifiant personnel ou contenu de coffre. Les UUID et signatures des essais de refus sont synthétiques.

| Requête | HTTP | Observation |
|---|---:|---|
| POST sans authentification | 401 | Frontal Supabase, authentification manquante |
| POST avec Bearer invalide, sans clé | 401 | Frontal, jeton refusé |
| HEAD sans clé | 401 | Frontal, corps vide |
| HEAD avec clé publiable | 204 | Exécution Edge, corps vide, cache HTTP interdit |
| POST avec clé, JSON invalide | 400 | Refus Clave |
| POST avec clé, champ `vault` manquant | 400 | Refus Clave |
| GET avec clé | 400 | Méthode refusée par Clave |
| POST avec clé, demande de défi sans session | 401 | Refus Clave avant SQL métier |
| POST avec clé et Bearer invalide | 401 | Frontal, jeton refusé |
| POST avec clé, lecture portant un nonce inconnu sans session | 401 | Refus Clave à l’authentification, inspection SQL du défi non atteinte |
| POST avec clé, corps de 524 289 octets | 400 | Refus Clave reçu par le client |
| Deuxième HEAD avec clé après plus de 60 s | 204 | Nouvelle vérification SQL, hors de la période de cache de la sonde |

**Total de 2 réponses 204, 4 réponses 400 et 6 réponses 401.** Aucun statut 5xx. Sur les 12 requêtes, 4 ont été arrêtées par le frontal et 8 ont atteint le moteur Edge. Les six refus du gestionnaire ont renvoyé uniquement `{"erreur":"Requête refusée."}` et `Cache-Control: no-store`. Les deux réponses 204 étaient vides avec le même contrôle du cache. Les contrôles de réponse n’ont détecté aucun marqueur interne recherché.

### Ce que prouvent les sondes

1. Par connexion SQL distincte sur Supabase, lancement de la requête de droits et de la requête de disponibilité du code dans `BEGIN READ ONLY`, avec `SET LOCAL ROLE clave_verifier`, puis `ROLLBACK`. Résultat observé avant annulation, `session_user=postgres`, `current_user=clave_verifier`, `transaction_read_only=on`, `restricted=true`, `ok=true`.
2. Depuis le moteur Edge hébergé, les deux 204 exigent le chargement du pilote, la validation de la configuration, une connexion avec validation TLS stricte, la prise du rôle local, ses contrôles de droits et la lecture `registry_history(NULL,NULL)` sans résultat. La sonde vérifie aussi les autres permissions d’exécution par signature. Elle ne demande aucun défi et ne modifie aucun registre. Le mode précis du pooler et le débit sous charge n’ont pas été mesurés.
3. Le chemin de réussite des opérations signées, les verrous concurrentiels, la consommation d’un défi après authentification et le `COMMIT` métier restent validés en laboratoire uniquement. Un 401 en l’absence de session ne démontre ni l’expiration d’une session réelle ni le rejet d’un nonce par PostgreSQL.

### Journaux

Le contrôle agrégé de `function_edge_logs` pour la fonction et sa version retrouve les 12 appels et la même répartition de statuts. Les événements du moteur observés dans `function_logs` concernent le démarrage et l’arrêt. Les journaux ont été examinés après le délai d’ingestion. L’agrégation utilise `event_message` et les valeurs des attributs de journal, sans retour de message brut ni d’en-tête.

Aucun marqueur recherché de JWT complet, clé API complète, mot de passe, clé privée, chaîne PostgreSQL, secret de synchronisation, chiffré ou détail de schéma interne n’a été détecté dans ces événements. La plateforme conserve des métadonnées techniques de requête, notamment des champs de préfixe et d’empreinte de clé. Ce contrôle ne couvre pas les charges authentifiées futures. Le code masque les erreurs du pilote. Le diagnostic reste limité pour distinguer une panne SQL d’un refus métier.

## Exécution locale

| Commande ou banc | Résultat final |
|---|---|
| `pnpm test:unit`, Node 24.22.3 | **126 réussis**, 0 échec, 0 ignoré. Les 124 tests préexistants étaient déjà au vert |
| `pnpm check`, Cargo hors ligne | **311 réussis**, 0 échec, 6 ignorés par défaut sur 317. Aucune modification du filtrage. Six avertissements de code inutilisé. Cible principale et documentation sans test supplémentaire |
| Deno 2.5.6, `check` sur [index.ts](../supabase/functions/clave-gateway/index.ts) | Réussi avec les dépendances npm et les types du pilote. Le paquet hébergé a été construit séparément par l’API Supabase |
| Deno `lint` sur le dossier de fonction | 3 fichiers vérifiés, 0 anomalie |
| Deno `test` sur [cloudGateway.test.js](../tests/unit/cloudGateway.test.js) | **8 réussis**, 0 échec. Ces 8 tests font également partie des 126 tests Node |
| [verify.mjs](../tests/sql/verify.mjs) | Réussi sur PGlite. Privilèges, isolation RLS, notifications simulées, cascade |
| [registry](../tests/sql/registry.mjs), [transactionsAudit](../tests/sql/transactionsAudit.mjs), [bootstrap](../tests/sql/bootstrap.mjs), [challengeAudit](../tests/sql/challengeAudit.mjs), [phase332](../tests/sql/phase332.mjs) | **5 sur 5** sur PGlite 0.6.3, moteur annoncé 19.0, et **5 sur 5** sur PostgreSQL natif 17.12. Concurrence multiprocessus vérifiée sur le moteur natif uniquement |
| `pnpm tauri dev --no-watch` avec configuration temporaire | Démarrage Windows réussi, HTTP 200 sur `127.0.0.1:55948`, fenêtre réactive et profil distinct créé. Fermeture du seul essai. Aucun déverrouillage ni connexion utilisateur |
| Supabase Edge Runtime local | Non exécuté. Docker et le moteur local étaient indisponibles. Les essais suivants utilisent `Deno.serve` ordinaire |

Lors du premier passage de 3.3C.1, le délai de lancement de `initdb` a été dépassé pour quatre bancs PostgreSQL dans le bac à sable Windows. Le dernier banc a refusé le vecteur Rust devenu trop ancien. Nouvelle génération par les mêmes tests Rust, puis reprise des cinq bancs natifs sur des bases temporaires limitées à `127.0.0.1` hors du bac à sable. Les cinq ont réussi. Les tests PGlite ont réussi dès le premier passage. Aucun test retiré, délai assoupli ou contrôle ignoré pour obtenir ces résultats.

## HTTP local sous Deno

Essai temporaire sur `127.0.0.1` avec la vraie fonction [gateway](../supabase/functions/clave-gateway/gateway.js), le chemin `/functions/v1/clave-gateway`, le [protocole](../supabase/functions/clave-gateway/protocol.js), Auth simulé et, pour les épreuves SQL, une base jetable. Le point d’entrée hébergé, le frontal JWT Supabase, les variables injectées et le routage de production ne participent pas à cet essai. Aucun secret de production n’a été utilisé.

| Cas | Résultat local constaté |
|---|---|
| POST conforme sans authentification | 401 |
| Jeton de test à trois segments refusé par le substitut Auth | 401 |
| GET interdit | 400 |
| JSON invalide | 400 |
| Corps de 524 289 octets | 400 reçu après correction |
| Paramètre `vault` manquant | 400 |
| Lecture de sauvegardes désactivée | 400 |
| Session SQL absente, appel direct du gestionnaire avec identité synthétique | 403 |
| Preuve d’origine avant émission du défi | 403 |
| Émission locale pour l’empreinte enregistrée | 200 |
| Signature de transport invalide | 403, défi conservé |
| Même opération correctement signée | 200, une création |
| Rejeu de la même preuve | 403 |

Les refus de saisie et d’authentification ci-dessus renvoient `Requête refusée.` avec `Cache-Control: no-store`, sans ouverture de connexion PostgreSQL. Les tests unitaires couvrent aussi le 503 lors d’une connexion indisponible et le 503 distinct lorsque l’accusé de `COMMIT` est perdu. Les statuts d’entrée actuels sont ceux du code, y compris 400 sur méthode et taille invalides.

### Corrections de 3.3C conservées dans la version 1

1. Deno pouvait couper la connexion avant la réception du 400 lorsque `Content-Length` annonçait un dépassement. Sur une série de 32 envois identiques de 524 289 octets, le client n’a reçu aucune des 32 réponses avant correction. Un en-tête de fermeture ou une annulation immédiate du flux n’a pas résolu le problème. Le gestionnaire jette maintenant les blocs du flux annoncé trop grand sans décodage, jusqu’au premier bloc dépassant 512 Kio ou jusqu’à 100 ms. Le refus reste obligatoire, même si le corps est plus court que déclaré. Après correction, **32 réponses 400 sur 32** sur cette série. Le test ajouté échouait avant correction et vérifie aussi un flux bloqué. Cette série ne garantit pas la livraison de la réponse à un expéditeur arbitrairement lent ou volumineux.
2. Si `pg.Client.connect()` échouait, le gestionnaire et la sonde ne recevaient pas le client à fermer. `openClient` tente désormais `end()` dès cet échec, masque les détails et ne réutilise pas le client. Le test couvre deux échecs successifs avec échec de fermeture. Un serveur PostgreSQL local sans TLS a aussi déclenché le refus attendu avec le vrai pilote et la validation TLS activée. Aucun repli automatique en clair.

### Sessions, signatures et transactions

- Les tests unitaires rejettent notamment compte divergent, rôle de service, anonymat, mauvaise audience, émetteur étranger, expiration, AAL1, session absente, récupération, facteur absent et refus d’Auth. La source Auth est simulée. La signature des JWT réels, la révocation effective d’une session Supabase et le contenu réel de `amr` restent à observer.
- Les vecteurs publics sont produits par les tests Rust [bootstrap_flow](../src-tauri/src/cloud/devices/tests/bootstrap_flow.rs) et [remote_registry](../src-tauri/src/cloud/devices/tests/remote_registry.rs). Les essais vérifient les signatures de transport, d’entrée, de défi administrateur et de réponse du candidat. Une modification du compte, de la session, de la tête, du nonce, de l’acteur, de l’opération ou du lot compromet la preuve et entraîne un refus.
- Dans le banc Deno, `pg@8.16.3` a réellement communiqué avec PostgreSQL 17.12 sur la boucle locale, sans TLS pour cet essai positif uniquement. La requête de sonde de `index.ts` a renvoyé vrai sous `clave_verifier`, `transaction_read_only = on`, puis `ROLLBACK`. Une autre transaction a conservé le même PID et le même identifiant de transaction avant et après Web Crypto. Après `COMMIT`, le rôle initial était rétabli. Aucun pooler hébergé n’a été impliqué.
- Pour la création locale, le banc a fixé sur la base jetable les valeurs publiques de coffre, de date et de défi déjà signées par le vecteur Rust. Cette adaptation du banc reproduit [bootstrap.mjs](../tests/sql/bootstrap.mjs). La [procédure SQL de phase 3.4](phase-3-4-amorcage-premier-compte.md) a été exécutée à vide puis après l’amorçage. Déclencheur actif, compteurs initiaux nuls, puis résultat **1, 1, 1, 1, 1, 0, 0, 0**. Aucun document de coffre créé.
- Les bancs SQL du dépôt contrôlent l’installation sur registre peuplé, neuf tables comparées, l’isolement entre comptes et sessions, les ACL de colonnes et le refus d’une permission excessive. Les témoins de suppression comptent zéro retrait, même provisoire, en cas de signature invalide ou session AAL1. Nonce remplacé, expiration, changement concurrent de rôle ou de session, refus de retrait final et erreur tardive sont couverts. Les écritures et le défi sont restaurés en cas d’annulation.
- Sur PostgreSQL natif, les concurrents attendent sous verrou. Une seule validation pour l’amorçage, la lecture et le renommage, puis refus du rejeu. Autre identité refusée, reprise de la même racine admise. Les révocations simultanées sont sérialisées. Les essais de rotation et de sauvegarde concernent exclusivement des données synthétiques locales.

## Validation à poursuivre après création manuelle du compte

- Vérifier l’inscription depuis Clave, l’empreinte immuable, l’OTP e-mail à six chiffres, le TOTP, la session AAL2 et les méthodes effectivement rapportées par Auth. Contrôler expiration et révocation sur des sessions de recette.
- Sur le premier ordinateur, vérifier l’unicité du premier administrateur, la correspondance de la tête locale avec l’accusé et la reprise de la même proposition. Utiliser les [contrôles en lecture seule de la phase 3.4](phase-3-4-amorcage-premier-compte.md).
- Sous une session autorisée, vérifier le refus d’un défi inconnu, expiré et rejoué. Refaire le contrôle des journaux après les opérations signées. Ne jamais collecter le jeton, les clés ou les enveloppes.
- Une fois l’enrôlement d’un autre ordinateur raccordé, qualifier l’accès du destinataire, les demandes, leur expiration, le refus, l’approbation et la concurrence. La recette croisée avec de vrais comptes reste différée. Aucune écriture de coffre personnel n’est requise.
