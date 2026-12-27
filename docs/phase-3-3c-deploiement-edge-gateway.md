# Clave Cloud 3.3C.1 — Migration et déploiement de la passerelle

**26 décembre 2026. La migration `20261226195830_clave_gateway_atomic` est appliquée et [clave-gateway](https://supabase.com/dashboard/project/bpedafhgfqaqunldmoxi/functions/clave-gateway) est active en version 1.** Deux sondes hébergées ont confirmé la connexion PostgreSQL en lecture seule sous le rôle restreint. Aucun compte n’a été créé. Les opérations signées avec une session réelle restent à valider en [phase 3.4](phase-3-4-amorcage-premier-compte.md).

## Cible et état avant application

Le projet `app-mdpClave` porte la référence `bpedafhgfqaqunldmoxi`, région `eu-west-1`, état `ACTIVE_HEALTHY`, offre Free, PostgreSQL 17.12 (`17.12.0.010`). La première intervention 3.3C avait suspendu le déploiement faute de migration. Lors de la reprise à 20 h 57 UTC, le CLI `pnpm dlx supabase@3.7.0` était authentifié. La référence et le nom de `supabase/.temp/linked-project.json` concordaient avec le connecteur Supabase et la cible annoncée par le CLI. La liaison était déjà correcte.

Avant application, trois migrations, six tables Clave, huit fonctions internes, aucun déclencheur d’inscription Clave et aucune Edge Function. RLS activée et forcée sur les six tables. Les compteurs de comptes, sessions, coffres et lignes du registre étaient nuls. La quatrième migration était absente par nom et version. L’historique a été relu avant l’écriture.

## Historique et prévisualisation

Le tableau récapitule l’état **après** application. Les trois premières migrations ont été comparées par taille et empreinte SHA-256 du texte UTF-8. Le CLI a enregistré la quatrième en plusieurs instructions. Leur comparaison est détaillée ci-dessous.

| Version et nom | Octets | SHA-256 local | Résultat distant |
|---|---:|---|---|
| [20261220193234_clave_cloud_vaults](../supabase/migrations/20261220193234_clave_cloud_vaults.sql) | 1 915 | `bdfe4a11128a17cb6f051daf1e9bd77050ee48e5b717727a75d859a8b2e4bdec` | Identique |
| [20261226184431_clave_device_registry](../supabase/migrations/20261226184431_clave_device_registry.sql) | 8 544 | `338d3bd7d2488bea41bae48e85c5d5d148b34180bbd0fd2df8df0df401db9348` | Identique |
| [20261226192745_clave_device_transactions](../supabase/migrations/20261226192745_clave_device_transactions.sql) | 15 936 | `6dcf1ce43f6b8c4495cbeb4cccc2ce40704623f6078ac84aadd84108d5eb07fd` | Identique |
| [20261226195830_clave_gateway_atomic](../supabase/migrations/20261226195830_clave_gateway_atomic.sql) | 23 702 | `f75f020d1f00fbec51ee653db732e2c8555aeadd1e4a99627cb08bc803290c84` | Appliquée, 58 instructions conformes |

### Opérations exécutées

1. Vérification du nom, de la taille et de l’empreinte des quatre fichiers actifs. La [migration auditée](phase-3-3b-audit-passerelle-atomique.md) est inchangée. Aucun déplacement de fichier. L’ancienne proposition reste dans `supabase/archives/` et les sauvegardes dans `supabase/en_attente/`.
2. `pnpm dlx supabase@3.7.0 db push --dry-run --remote=bpedafhgfqaqunldmoxi` a annoncé exclusivement `20261226195830_clave_gateway_atomic.sql`, sans fichier de rôles ni données d’amorçage. La cible affichée était `app-mdpClave` en production.
3. Après nouvelle vérification de la liaison et des quatre empreintes, `pnpm dlx supabase@3.7.0 db push --remote=bpedafhgfqaqunldmoxi --skip-vault --yes` a appliqué cette unique migration en un lot transactionnel. Code de sortie 0. La mise à jour des secrets Vault par le CLI était explicitement exclue. Les changements de droits prévus par le SQL audité font partie de la migration.
4. L’historique Supabase contient les quatre versions attendues. La seconde prévisualisation indique `upToDate: true` et les listes de migrations, de rôles et de données d’amorçage sont vides. Aucun rejeu ni réparation d’historique.

La migration de 23 702 octets apparaît en 58 éléments dans `supabase_migrations.schema_migrations.statements`. Leur concaténation avec un LF produit 23 625 octets et ne reproduit pas le fichier original. Le contrôle a donc comparé la longueur et le SHA-256 de chaque instruction distante à la tranche correspondante du fichier, dans l’ordre. **58 sur 58 concordent**. Seuls les points-virgules de séparation et espaces ou fins de ligne intercalaires et finaux sont hors des tranches. Les deux `DELETE` font partie de corps de fonctions. Ils n’ont pas été appelés pendant l’installation.

Un contrôle complémentaire de `xmin` sur Supabase retrouve **une même transaction pour 23 lignes**. Elles correspondent à l’inscription dans l’historique, au déclencheur d’origine, aux trois nouvelles tables, aux dix nouvelles fonctions et aux huit politiques restrictives ajoutées sur le coffre et Realtime. Le contrôle a uniquement renvoyé des agrégats.

## Vérification du schéma hébergé

Les empreintes du catalogue concordent avec PostgreSQL 17.12 natif sur **14 objets sur 14 avant application**, puis **27 sur 27 après application**. Les neuf tables ont été comparées par colonnes, types, nullabilité, valeurs par défaut, expressions générées, contraintes, index, indicateurs RLS, politiques et déclencheurs applicatifs. Les 18 fonctions ont été comparées par paramètres, types de retour, corps, volatilité, mode de sécurité et configuration. Propriétaires, droits effectifs, accès au schéma et politiques Realtime ont été examinés séparément. Le banc local simule les services Auth et Realtime.

- `clave_internal.device_origins`, `origin_challenges` et `device_challenges` existent. Les quatorze clés étrangères en cascade des tables Clave sont validées. Aucun enregistrement de compte ou de registre avant, après application ou après la recette HTTP.
- Le déclencheur `clave_device_origin` est actif sur `auth.users`, après chaque insertion, et appelle `capture_device_origin()`. Le contrôle du déclencheur est structurel. Son effet sur une nouvelle inscription réelle reste à vérifier.
- `session_active()` et `lock_session()` sont installées. L’écrivain peut créer la première tête. Le vérificateur a perdu l’exécution directe de `registry_append`.
- Les quatre politiques restrictives du coffre et les quatre de Realtime sont présentes. La lecture initiale du propriétaire subsiste. Le déclencheur `clave_vault_changed` reste actif et sa fonction inclut la révision dans le signal privé. Aucune publication PostgreSQL des tables Clave.

### Contrat SQL de la fonction

Les neuf signatures suivantes sont celles que `clave_verifier` peut exécuter dans `clave_internal`. Les types et l’ordre des paramètres concordent avec le code et avec la base locale de référence.

| Signature | Retour | Projet hébergé |
|---|---|---|
| `origin_ticket(bytea)` | coffre, nonce et instant | Présente, conforme |
| `inspect_origin(uuid,uuid,uuid)` | boolean | Présente, conforme |
| `register_origin(uuid,uuid,uuid,bytea,uuid,bytea,jsonb,jsonb)` | bigint | Présente, conforme |
| `issue_challenge(uuid,uuid)` | uuid | Présente, conforme |
| `inspect_challenge(uuid,uuid,uuid,uuid,uuid)` | projection du registre | Présente, conforme |
| `lock_challenge(uuid,uuid,uuid,uuid,uuid,jsonb)` | void | Présente, conforme |
| `complete_challenge(uuid,uuid,uuid,uuid,uuid,jsonb,text,bytea,jsonb,jsonb)` | bigint | Présente, conforme |
| `registry_history(uuid,uuid)` | lignes de `device_entries` | Présente, conforme |
| `registry_batch(uuid,uuid,uuid,bytea)` | lignes de `device_envelopes` | Présente, conforme |

`registry_append(uuid,uuid,uuid,bytea,jsonb,jsonb)` existe et renvoie un bigint. Son exécution directe par `clave_verifier` est interdite. Seul l’écrivain la conserve pour la finalisation. Les lectures `point` et `points` sont bloquées par défaut avant Auth. `read_points` n’est pas une dépendance active.

### Droits déjà en place

RLS activée et forcée sur `public.clave_vaults` et les huit tables internes. Seul `authenticated` parmi les rôles d’API examinés dispose de la lecture du coffre, sous `clave_read_own_vault` avec propriétaire égal à `auth.uid()` et utilisateur non anonyme. Aucun droit direct d’écriture, y compris par colonne, pour `anon`, `authenticated`, `authenticator`, `service_role` ou les deux rôles internes. `service_role` dispose de `BYPASSRLS` mais n’a pas les droits de table. Le propriétaire `postgres` est privilégié et contourne RLS.

Les rôles internes sont sans connexion, sans héritage automatique, sans superprivilège ni contournement RLS. Les rôles d’API ne peuvent prendre aucun de ces rôles ni utiliser le schéma interne. Le vérificateur ne peut ni prendre le rôle écrivain ni accéder directement aux tables internes. L’écrivain reste soumis à `registry_account`, en lecture et en écriture. La politique restrictive `envelope_delete_revoked_only` exige une révocation et un rôle nul pour le même destinataire. Sur les enveloppes seules `distribution_seq`, `kem`, `nonce` et `ciphertext` sont modifiables.

Les 18 fonctions ont un `search_path` vide et aucune n’est exécutable par les rôles d’API de l’audit. Les fonctions de registre, d’origine et de défi en `SECURITY DEFINER` relèvent de l’écrivain soumis à RLS. Les deux contrôles de session et la capture d’origine utilisent le propriétaire privilégié `postgres`. L’écrivain peut lire l’origine sans la remplacer. Sur les deux tables de défis, il ne peut modifier que `deadline` et `nonce` par mise à jour. PostgreSQL ne vérifie pas lui-même les signatures des appareils.

## Code local et exécution

- [index.ts](../supabase/functions/clave-gateway/index.ts) est le point d’entrée `Deno.serve`. Il initialise Auth, le pilote et la sonde `HEAD`. Il importe `npm:pg@8.16.3`, `npm:@noble/post-quantum@0.5.4/ml-kem.js` et les types `npm:@types/pg@8.15.5`. Aucun autre fichier de fonction, carte d’imports ou configuration JWT locale propre au projet. Les dépendances directes sont fixées. Le dossier ne fige pas les versions transitives.
- [gateway.js](../supabase/functions/clave-gateway/gateway.js) utilise `node:buffer`, les flux Web, `fetch`, `AbortSignal.timeout`, le décodage UTF-8 strict et les requêtes paramétrées. Le JSON compact ordonné est borné à 512 Kio. Les deux corrections locales portent sur la réception d’un corps trop grand et la fermeture du client en échec d’ouverture. Voir les [preuves de test](phase-3-3c-tests-gateway-hebergee.md).
- [protocol.js](../supabase/functions/clave-gateway/protocol.js), inchangé, contrôle formats, rôles, signatures Web Crypto ECDSA P-256/SHA-256 et empreintes des lots. La signature de transport lie méthode, chemin, projet, compte, coffre, session, appareil, défi, tête, opération et contenu. La preuve d’entrée est distincte. Pour une approbation, la réponse du candidat est aussi vérifiée. Le serveur valide la clé publique ML-KEM et efface le secret éphémère de cette validation. Il ne dispose ni du secret de synchronisation ni des clés privées d’appareil.

Le CLI a envoyé exactement ces trois fichiers à Supabase via `pnpm dlx supabase@3.7.0 functions deploy clave-gateway --remote=bpedafhgfqaqunldmoxi --use-api --yes`. Code de sortie 0. [Bundling par l’API Supabase](https://supabase.com/docs/reference/cli/supabase-functions-deploy), sans Docker. Aucune autre fonction publiée ou supprimée. Les [imports npm](https://supabase.com/docs/guides/functions/dependencies) ont été chargés par le moteur hébergé. Les trois fichiers relus sur Supabase sont strictement identiques aux sources locales.

| Métadonnée distante | Valeur |
|---|---|
| Nom et état | `clave-gateway`, `ACTIVE`, version **1** |
| Entrée | `supabase/functions/clave-gateway/index.ts` |
| Vérification JWT | `verify_jwt = true` |
| Empreinte de source Supabase | `07b1e551de8498985fe932fc84a5aeaa5dbc9ecfb3ff4f9c4c20fdb55b9839c7` |
| URL | `https://bpedafhgfqaqunldmoxi.supabase.co/functions/v1/clave-gateway` |

### Authentification et secrets

La configuration hébergée confirme `verify_jwt = true`. La lecture publique du [répertoire JWKS du projet](https://bpedafhgfqaqunldmoxi.supabase.co/auth/v1/.well-known/jwks.json) a renvoyé une clé ES256. Les revendications d’une session réelle restent à contrôler. Le [contrôle JWT de plateforme](https://supabase.com/docs/guides/functions/auth-headers) accepte les signatures asymétriques et peut aussi laisser passer une clé API. La clé publiable seule ne doit ouvrir aucune opération métier.

La passerelle vérifie le Bearer via `GET /auth/v1/user` sur l’origine fixée, sans redirection. Elle recoupe `sub`, rôle, audience, émetteur, expiration, session, compte non anonyme, e-mail confirmé, TOTP vérifié, AAL2 et méthodes mot de passe et TOTP, hors récupération. La confirmation OTP e-mail à six chiffres reste dans le parcours Auth. Le code Edge ne réclame pas une entrée OTP séparée dans `amr`. Les [sessions Supabase](https://supabase.com/docs/guides/auth/sessions) doivent ensuite être contrôlées en base, avec expiration, appartenance et verrou lors de la décision. Les fonctions SQL correspondantes sont installées. Aucun JWT de compte réel n’a été utilisé.

| Variable attendue | Nature et usage | Vérification |
|---|---|---|
| `SUPABASE_URL` | Origine publique du projet | Présente, contrôle d’égalité au démarrage réussi |
| `SUPABASE_PUBLISHABLE_KEYS` | Dictionnaire de clés publiables | Présent, clé publique par défaut disponible sur le projet |
| `SUPABASE_ANON_KEY` | Ancienne clé publique de repli | Présente, branche de repli non testée séparément |
| `SUPABASE_DB_URL` | Connexion PostgreSQL réservée au serveur | Présente, deux ouvertures de sonde réussies avec vérification TLS |

L’inventaire CLI était vide avant la première publication. Les [variables réservées sont injectées automatiquement par Supabase](https://supabase.com/docs/guides/functions/secrets). Après publication, l’inventaire comportait sept noms dont les quatre attendus. Seuls la présence des noms et le fonctionnement ont été contrôlés. Le démarrage confirme qu’au moins une source de clé pour Auth a été sélectionnée. Aucun secret spécifique créé, modifié ou transmis au bureau. La fonction n’utilise pas la clé `service_role`.

### Connexion, transaction et limites

Le pilote conserve [le même client pour toute la transaction](https://node-postgres.com/features/transactions). Les paramètres sont reconstruits depuis l’adresse de plateforme, avec contrôle du nom de base, de l’hôte et du compte, validation TLS stricte et délai de connexion de 5 s. Connexion initiale privilégiée puis `BEGIN`, `SET LOCAL ROLE clave_verifier`, contrôle des permissions, identité validée limitée à la transaction. L’appel Auth, borné à 5 s, précède `BEGIN`. Les requêtes attendent la précédente, sans préparation nommée. Délai SQL de 5 s par instruction et inactivité transactionnelle de 8 s.

**Justification du rôle initial.** Les deux seules connexions non superutilisatrices pouvant prendre `clave_verifier` sont `postgres` et `cli_login_postgres`. La seconde est réservée au CLI et peut elle-même devenir `postgres`. Le vérificateur est `NOLOGIN`. L’adresse de plateforme est limitée par le code au compte `postgres` direct ou à son équivalent qualifié pour le pooler du projet. Ce compte est le seul point d’entrée applicatif existant compatible avec l’attribution de rôle de la migration. Les privilèges administratifs ne sont nécessaires à aucune opération métier.

La sonde SQL sur le projet a observé `session_user = postgres`, `current_user = clave_verifier`, lecture seule active, `restricted = true` et `ok = true`. La sonde Edge a ensuite confirmé les mêmes contrôles de rôle effectif et de droits avec deux HTTP 204. Le pilote impose `rejectUnauthorized: true`. Ni l’URL, ni le port, ni le certificat n’ont été exportés. Le choix exact entre connexion directe et pooler n’a pas été mesuré.

**Risque résiduel.** Le rôle initial dispose de `BYPASSRLS` et de privilèges d’administration. `SET LOCAL ROLE` limite le chemin de traitement audité. Il ne protégerait pas d’un remplacement malveillant du code serveur. Une identité de connexion dédiée, limitée à la prise du rôle vérificateur, nécessiterait un changement SQL, un secret serveur et une adaptation de la liste des comptes acceptés. Aucun de ces changements n’a été effectué.

L’inspection est sans suppression. Web Crypto vérifie les signatures pendant la transaction. La base verrouille la session puis le compte ou la tête et le défi, recontrôle l’état, exécute l’opération et vérifie encore la session. Le retrait ciblé exige une seule ligne valide, aux lignes 265–267 et 379–382 de la migration. L’amorçage exige l’empreinte figée lors de l’inscription et sérialise par compte. Une reprise exige une nouvelle preuve de la même proposition avec l’administrateur encore actif.

La réponse attend `COMMIT`. Sur erreur, tentative de `ROLLBACK` puis fermeture, sans réutilisation. Une coupure pendant l’accusé de validation produit un résultat incertain et exige une relecture. La sonde ouvre une transaction en lecture seule et l’annule systématiquement. Elle mutualise le résultat pendant une minute par instance. Elle ne limite pas le nombre global d’instances.

Un client par requête authentifiée peut saturer la base sous concurrence. Aucune limite globale dans ce code. Vérifier la file d’attente, les délais de connexion, les requêtes longues et la mémoire avec les [limites Free](https://supabase.com/docs/guides/functions/limits) de 256 Mo, 2 s de CPU et 150 s de durée de vie du processus de traitement. Le [pooler partagé en mode transaction](https://supabase.com/docs/guides/database/connecting-to-postgres) convient aux connexions courtes, sans préparation nommée ni requêtes simultanées sur la même connexion. Le mode réellement injecté reste inconnu. Ne pas désactiver TLS en cas d’échec.

Le pilote existant a réussi les sondes hébergées. Aucun changement de pilote ou d’architecture transactionnelle. Il reste à qualifier le parcours signé sous session réelle et les performances en charge.

## Décision pour la suite

Les conditions techniques de la [recette avec le premier compte](phase-3-4-amorcage-premier-compte.md) sont réunies. Voir les [résultats HTTP et les limites](phase-3-3c-tests-gateway-hebergee.md). La création du compte reste manuelle et différée. Le [contrôle initial des résidus](phase-3-3c-nettoyage-compte-test.md) est antérieur à l’installation des trois nouvelles tables, elles aussi vides à présent.

La synchronisation personnelle, les écritures clientes du coffre, les sauvegardes et la restauration restent désactivées. Aucun changement d’interface, du format v6 ou de la récupération de 160 bits. Aucun commit, push Git ou lancement de version.
