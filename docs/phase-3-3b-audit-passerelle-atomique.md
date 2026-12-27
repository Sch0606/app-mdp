# Clave Cloud 3.3B — Vérification de la consommation des défis

**Avis favorable pour la seule version corrigée, à installer dans une transaction unique.** Sa soumission a été refusée. Elle n’est pas appliquée. La fonction Edge n’est pas déployée.

## Identification et contrôle distant

Le texte transmis au connecteur Supabase sous le nom `clave_gateway_atomic` est identique au [SQL local `20261226195830_clave_gateway_atomic.sql`](../supabase/migrations/20261226195830_clave_gateway_atomic.sql), y compris la fin de ligne LF. Il contient 400 lignes, 23 702 octets. SHA-256 `f75f020d1f00fbec51ee653db732e2c8555aeadd1e4a99627cb08bc803290c84`. Le numéro est celui du fichier local. Supabase n’a enregistré aucun numéro pour cette soumission.

La vérification en lecture seule après le refus sur `bpedafhgfqaqunldmoxi` a retrouvé exclusivement `20261220193234_clave_cloud_vaults`, `20261226184431_clave_device_registry` et `20261226192745_clave_device_transactions`. Les empreintes des trois contenus correspondent aux fichiers locaux. Les cinq tables du registre et le coffre ont toujours RLS activée et forcée. Aucune des trois nouvelles tables ni des nouvelles fonctions, aucun déclencheur d’origine sur Auth, aucune fonction Edge. Les compteurs de comptes et de coffres sont restés à zéro. Aucun accès au contenu des coffres, aucune écriture à distance pendant cette vérification.

## Comparaison avec la proposition refusée

| Contrôle | [Ancienne version, 290 lignes](../supabase/archives/20261226192907_clave_gateway.sql) | [Version corrigée, 400 lignes](../supabase/migrations/20261226195830_clave_gateway_atomic.sql) |
|---|---|---|
| Premier appareil | Retrait lignes 177–179 avant les derniers contrôles SQL et les insertions | Inspection préalable, signatures, origine et racine vérifiées, création ou reprise contrôlée, retrait lignes 265–267 |
| Registre | `take_challenge` retirait le défi lignes 268–270 avant la signature | `inspect_challenge` lit, la passerelle vérifie, SQL verrouille et revalide, exécute l’opération puis retire le défi lignes 379–382 |
| Écriture directe | `clave_verifier` pouvait exécuter `registry_append` | L’accès direct est retiré ligne 387. Seul l’écrivain y accède à travers la fonction finale pour les requêtes de la passerelle |
| Anomalie ou réémission | Annulation possible après un retrait trop précoce | État contrôlé sous verrou et échéance réévaluée dans le retrait final. Exactement une ligne exigée |
| Frontière de transaction | Même connexion, transaction déjà unique | Même principe, double contrôle de la session et contrôle de l’état observé avant décision |

Le fichier initial reste hors des migrations actives. Les migrations déjà enregistrées ne sont pas modifiées. La correction est additive et conserve les primitives cryptographiques, la durée de 60 secondes et les clés primaires.

## Les deux seules suppressions

**[Premier appareil, lignes 265–267](../supabase/migrations/20261226195830_clave_gateway_atomic.sql#L265)**

```sql
  delete from clave_internal.origin_challenges t where t.owner_id = account
    and t.session_id = (clave_internal.claims()->>'session_id')::uuid and t.nonce = p_token
    and t.deadline > clock_timestamp() returning t.nonce into strict consumed;
```

La clé primaire `(owner_id, session_id)` ligne 131 borne le retrait à une ligne. Le compte vient de l’identité authentifiée. Projet, session, origine, coffre, engagement initial et défi sont contrôlés lignes 203–212. La session est verrouillée en lecture partagée. Un verrou transactionnel par compte sérialise la création même en l’absence de tête. Le défi est verrouillé par `FOR UPDATE`. Les contrôles de la racine et du rôle administrateur suivent lignes 214–235. Si le registre existe déjà, seule une nouvelle preuve de la même racine pour le même administrateur toujours actif permet un accusé de reprise, sans autre création (239–248). Sinon, les quatre insertions ont lieu lignes 250–261. La session est de nouveau contrôlée ligne 264.

**[Registre, lignes 379–382](../supabase/migrations/20261226195830_clave_gateway_atomic.sql#L379)**

```sql
  delete from clave_internal.device_challenges c
    where c.owner_id = clave_internal.account_id() and c.vault_id = p_vault
      and c.session_id = (clave_internal.claims()->>'session_id')::uuid and c.nonce = p_token
      and c.deadline > clock_timestamp() returning c.nonce into strict consumed;
```

La clé primaire `(owner_id, vault_id, session_id)` ligne 82 borne le retrait à une ligne. Les lignes 333–345 verrouillent la session, la tête du bon projet et le défi. La nouvelle projection est comparée à celle produite par PostgreSQL avant vérification de la signature. Un changement de tête, de génération, de rôle, de clé de signature, de clé candidate ou du nombre de membres rejette la demande. Les lignes 360–376 valident l’opération. Pour une écriture, `registry_append` et le contrôle du numéro de séquence interviennent lignes 367–368. Pour une lecture, la passerelle verrouille avant la lecture et contrôle le résultat avant la finalisation. La session est de nouveau vérifiée ligne 378.

Dans les deux cas, [`RETURNING … INTO STRICT`](https://www.postgresql.org/docs/17/plpgsql-statements.html) exige exactement une ligne. En cas d’absence, de remplacement, de retrait empêché ou d’expiration, une exception invalide aussi les écritures précédentes.

## Ce que l’installation change

- Aucune suppression, mise à jour ni insertion de données applicatives au niveau principal. Les deux `DELETE` sont des définitions de fonctions sans appel à l’installation. Aucun `DROP`, `TRUNCATE` ni `UPDATE` autonome. Les deux `ON CONFLICT DO UPDATE` (178, 288–289) remplacent le nonce et l’échéance du seul périmètre concerné lors d’une nouvelle émission.
- Les cinq `ON DELETE CASCADE` (79, 83, 97, 127, 128) vont de la session ou de la tête vers ses défis, de l’utilisateur vers son origine et de l’origine vers ses défis. Aucune suppression de défi ne se propage en sens inverse. Les autres mentions de `DELETE` sont les politiques restrictives (14–15, 42–43) et les droits des deux tables de défis (92, 140).
- Le déclencheur Auth (123–124) s’applique aux futures inscriptions. La fonction de notification du coffre (18–25) émettra la révision sur le canal privé lors des prochaines écritures. Aucun envoi à l’installation. Les opérations métier futures restent distinctes, notamment le [retrait d’une enveloppe révoquée](../supabase/migrations/20261226192745_clave_device_transactions.sql#L264) dans la migration déjà déployée.
- Les politiques existantes sont conservées et huit politiques restrictives ajoutées. Les trois nouvelles tables sont sous RLS activée et forcée. Les politiques de défis isolent propriétaire et session non anonyme. Le nonce et l’échéance sont contrôlés dans les fonctions. Aucun accès direct aux défis pour les rôles d’API ou `clave_verifier`. Le rôle écrivain dispose de la mise à jour des seules colonnes `nonce` et `deadline` sur ces tables.
- La comparaison locale des autorisations des neuf tables et huit fonctions préexistantes révèle deux différences. L’écrivain reçoit `INSERT` sur `device_heads` (141). Le vérificateur perd l’appel direct à `registry_append` (387). Le rôle de déploiement peut désormais prendre explicitement `clave_verifier` sans héritage automatique (144). La création dans le schéma interne et la prise du rôle écrivain sont temporaires (145–147, 398–400).
- Le chemin de recherche est vide. Les fonctions de registre en droits de l’écrivain restent soumises à RLS. Les deux fonctions de session et le déclencheur Auth utilisent le propriétaire privilégié. Aucun privilège de table Auth n’est accordé à la passerelle.

## Transaction et vérification cryptographique

L’appel réseau à Supabase Auth précède l’ouverture de la transaction. [Le pilote crée un seul client PostgreSQL](../supabase/functions/clave-gateway/index.ts#L18). La passerelle ouvre la transaction, applique le rôle restreint et place l’identité authentifiée dans la transaction. [`rows()`](../supabase/functions/clave-gateway/gateway.js#L64) utilise toujours ce même client, conformément à la [documentation du pilote](https://node-postgres.com/features/transactions). Les signatures sont vérifiées par Web Crypto pendant que la transaction est ouverte. PostgreSQL n’exécute pas lui-même ces calculs.

- [Premier appareil](../supabase/functions/clave-gateway/gateway.js#L73), inspection puis `authorizeOrigin` et enfin `register_origin`. Les [signatures de transport et d’entrée](../supabase/functions/clave-gateway/protocol.js#L132), l’identité et le lot sont vérifiés avant tout appel final.
- [Registre](../supabase/functions/clave-gateway/gateway.js#L87), inspection puis `authorize`, écriture finale ou lecture vérifiée suivie de la finalisation. Le [message signé](../supabase/functions/clave-gateway/protocol.js#L105) inclut la méthode, le chemin, le projet, le compte, le coffre, la session, l’appareil, le nonce, la tête, l’opération et son contenu. Les vérifications supplémentaires d’une approbation portent aussi sur la réponse du candidat et le lot.
- [Avant la réponse](../supabase/functions/clave-gateway/gateway.js#L182), la passerelle prépare le résultat puis attend `COMMIT`. Toute erreur avant validation entraîne une annulation. Après une coupure pendant l’accusé de `COMMIT`, le résultat peut être inconnu. Relire le registre avant toute nouvelle décision. L’atomicité garantit au plus une consommation validée du défi, pas la réception d’une réponse.
- Le serveur et le rôle de vérification constituent une frontière de confiance. Les fonctions SQL ne prouvent pas qu’un détenteur privilégié de ce rôle a réellement exécuté Web Crypto. Le service ne doit jamais exposer cet accès. Le contrôle de rôle précède l’envoi des données de session. La connexion de plateforme initiale reste privilégiée.

## Résultats locaux sur ce SQL exact

Les bases jetables reproduisent les interfaces Auth et Realtime avec des identités et des charges synthétiques. Les signatures sont réelles. [Le banc spécialisé](../tests/sql/challengeAudit.mjs) compare les lignes persistées et utilise des témoins pour distinguer une suppression annulée d’une suppression jamais exécutée.

| Test | Résultat |
|---|---|
| Installation sur registre déjà peuplé | Neuf tables comparées avant et après, aucune différence de données. Anciennes politiques conservées et droits contrôlés séparément. |
| Même nonce, deux comptes et deux sessions du premier | Seule la ligne du bon compte et de la bonne session est retirée. Les deux autres restent inchangées. |
| Signature de transport invalide ou session AAL1 | Aucun retrait, même provisoire, dans les deux parcours. |
| Signature d’entrée invalide malgré un transport signé, appareil révoqué, nonce remplacé ou expiré | Refus sans retrait et sans modification persistée. |
| Changement de session ou de rôle après la preuve, sur PostgreSQL natif | Refus. Seul le changement indépendant est conservé. |
| Erreur tardive de tête, expiration pendant l’écriture ou témoin empêchant le retrait final | Annulation intégrale des écritures, défi conservé. |
| Coupure simulée avant envoi du COMMIT | Réponse 503, retrait provisoire annulé, registre et défi restaurés. Même identifiant de processus et de transaction avant inspection, après signature et avant validation. |
| Deux demandes simultanées sur PostgreSQL natif | Blocage observé via `pg_blocking_pids`. Une réussite et un refus pour l’origine, la lecture et le renommage signé. Rejeu refusé. |
| Deuxième installation concurrente avec une autre identité | Refus. Un seul administrateur, une seule entrée initiale et une seule enveloppe. |

Les essais séquentiels passent sur PostgreSQL 17.12 natif et PGlite. La concurrence utilise PostgreSQL natif. Voir les [preuves de transaction et d’annulation](../tests/sql/challengeAudit.mjs#L295), le [premier appareil](../tests/sql/bootstrap.mjs#L113) et les [parcours complets du registre](../tests/sql/phase332.mjs#L198). Les 124 tests unitaires Node, les six tests Deno de la passerelle, le contrôle de types et le lint Deno ont réussi.

## Décision

La version corrigée peut être acceptée en une seule transaction. Ne pas appliquer l’archive précédente. La surveillance de l’historique, des autorisations, des fonctions et de la connexion Edge hébergée reste à effectuer après une éventuelle installation. Aucune preuve de fonctionnement avec un compte réel n’est revendiquée. Aucun compte n’a été créé ou modifié et les sauvegardes restent hors déploiement.
