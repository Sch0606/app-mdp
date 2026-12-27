# Clave Cloud 3.3B — Audit de la passerelle et état du déploiement

> Cette analyse concerne la proposition archivée. Consulter le [contrôle de la migration corrigée](phase-3-3b-audit-passerelle-atomique.md) pour la décision actuelle. Les anciens numéros de ligne JavaScript précèdent la correction.

**Ne pas accepter la version soumise.** L’installation ne supprime aucune donnée existante. Les deux suppressions sont bornées et annulables. En revanche, la règle demandée impose la validation complète avant même l’exécution du `DELETE`. La passerelle garantit actuellement cet ordre pour le `COMMIT` uniquement.

## Périmètre exact

Le texte soumis sous le nom SQL `clave_gateway` correspond aux 290 lignes de [20261226192907_clave_gateway.sql](../supabase/archives/20261226192907_clave_gateway.sql), soit 17 334 octets, SHA-256 `ef8e8c7cb8adc8fbcc234b194d72e2419f810c4d27175176dadd9fdf5c1e0877`. Le préfixe local initial `20261226165457` aurait placé cette migration avant ses dépendances. Le nouveau numéro local n’est pas une version enregistrée sur Supabase. `clave-gateway` désigne la fonction Edge distincte.

La soumission a été refusée. Le contrôle distant en lecture seule sur `bpedafhgfqaqunldmoxi` a confirmé l’absence de cette version, des trois nouvelles tables, du déclencheur Auth et des six nouvelles fonctions. Aucune modification distante pendant cet audit. Les observations sur le comportement de la passerelle proviennent du code et des bases jetables.

## Inventaire complet des opérations

| Lignes SQL | Nature et conséquence |
|---|---|
| Tout le fichier | Aucun `DROP`, `TRUNCATE`, `DELETE` sans filtre ni `UPDATE` autonome. Aucune boucle de purge, aucun appel de consommation pendant l’installation. |
| 10–13, 38–41 | `FOR UPDATE` et `FOR DELETE` dans des politiques restrictives sur le coffre et Realtime. Ces clauses restreignent les actions des clients. |
| 16–23 | `CREATE OR REPLACE` change le corps de la fonction de notification. Une future insertion ou modification du coffre signalera la révision sur le canal privé du propriétaire. La ligne et le chiffré ne sont pas transmis. |
| 64, 68, 82, 112–113 | Cinq références `ON DELETE CASCADE`. Supprimer une session retire ses deux types de défis. Supprimer une tête retire ses défis de registre. Supprimer un utilisateur retire son origine et supprimer une origine retire ses défis. Ces cascades vont du parent vers l’enfant. Aucune ne remonte depuis un défi. |
| 77, 125 | Droits de suppression et de mise à jour sur les deux nouvelles tables de défis. Aucun ordre de suppression à ces lignes. |
| 146–149, 247–252 | Deux `ON CONFLICT DO UPDATE` sans `WHERE` final. En cas de conflit, seule la ligne ayant la même clé primaire reçoit un nouveau `nonce` et une nouvelle `deadline`. Une nouvelle émission rend donc inutilisable le défi précédent du même périmètre, même encore valide. Une émission concurrente peut imposer de recommencer. |
| 177–179, 268–270 | Les deux seules instructions `DELETE`, dans des fonctions distinctes. Une requête de consommation suit l’une des deux branches. |
| 266–267 | `SELECT … FOR UPDATE` verrouille la tête du registre sans en changer les valeurs. |

Les défis durent 60 secondes à l’émission (lignes 66 et 115). L’expiration les rend inutilisables sans les effacer automatiquement. La ligne peut ensuite être remplacée à la réémission ou disparaître par cascade. Il s’agit de défis de transport, distincts des demandes d’autorisation conservées dans `device_requests`.

### Premier appareil — lignes 177 à 179

```sql
  delete from clave_internal.origin_challenges t where t.owner_id = account
    and t.session_id = (clave_internal.claims()->>'session_id')::uuid and t.nonce = p_token
    and t.deadline > clock_timestamp();
```

Zéro ou une ligne de `clave_internal.origin_challenges`. La clé primaire est `(owner_id, session_id)` (ligne 116). Le propriétaire vient de `account_id()` (ligne 163). Le projet est contrôlé ligne 172. Le verrou transactionnel par compte puis la recherche de l’origine par propriétaire, coffre et empreinte (174–176) précèdent la suppression. Le coffre est donc vérifié séparément.

[La passerelle](../supabase/functions/clave-gateway/gateway.js#L70) exécute `authorizeOrigin` avant `register_origin`. Les [deux signatures](../supabase/functions/clave-gateway/protocol.js#L132) sont contrôlées avant le SQL. Il reste toutefois le contrôle de session ligne 180, les validations de la racine et du lot (182–203) et la vérification d’une éventuelle création antérieure (207–218). Un retour idempotent exige une preuve fraîche de la même entrée avec un administrateur encore actif. En première création, les lignes 219–230 insèrent une tête, un appareil, une entrée et une enveloppe. Une erreur annule tout, y compris le retrait du défi.

### Registre — lignes 268 à 270

```sql
  delete from clave_internal.device_challenges c where c.owner_id = h.owner_id and c.vault_id = p_vault
    and c.session_id = (clave_internal.claims()->>'session_id')::uuid and c.nonce = p_token
    and c.deadline > clock_timestamp();
```

Zéro ou une ligne de `clave_internal.device_challenges`. La clé primaire est `(owner_id, vault_id, session_id)` (ligne 67). La tête `h` est lue et verrouillée avec le propriétaire de la session, le coffre et le projet (266–267). Le défi est lié à une session et à un coffre. L’appareil signataire est contrôlé séparément.

L’état de la session est revalidé ligne 271, puis les clés et rôles sont recherchés lignes 272–281. [`take_challenge` est appelé ligne 82 avant `authorize` ligne 84](../supabase/functions/clave-gateway/gateway.js#L82). Le [contrôle de signature](../supabase/functions/clave-gateway/protocol.js#L169) et l’action métier suivent donc le retrait provisoire. La date limite est évaluée pendant le `DELETE`, sans nouveau contrôle juste avant le `COMMIT`.

### Atomicité et limites de confiance

- Le [contrôle Auth](../supabase/functions/clave-gateway/gateway.js#L35) précède la transaction. La passerelle valide le jeton auprès d’Auth, le compte, le courriel confirmé, le mot de passe et le second facteur TOTP. [Elle ouvre une transaction](../supabase/functions/clave-gateway/gateway.js#L121), prend le rôle restreint, vérifie ses droits, positionne localement les informations d’identité validées et garde la même connexion. `session_active()` (45–56) vérifie niveau AAL2, caractère non anonyme, expiration, session Auth et propriétaire.
- [Lignes 159–177](../supabase/functions/clave-gateway/gateway.js#L159), la réponse est préparée avant `COMMIT` et renvoyée après celui-ci. Une erreur avant validation entraîne `ROLLBACK`. Une coupure après envoi du `COMMIT` peut laisser le résultat inconnu au client. Relire l’état avant de recommencer.
- Le verrou par compte ou par tête sérialise les tentatives. Une seconde transaction ne peut valider une seconde consommation du même défi. Après validation de la première, zéro ligne correspond et `IF NOT FOUND` lève une exception. Après annulation, une tentative valide reste possible si le défi est encore courant. La garantie porte sur **au plus une consommation validée**, sans garantie de livraison de la réponse. Voir [isolation des transactions](https://www.postgresql.org/docs/17/transaction-iso.html) et [verrouillage PostgreSQL 17](https://www.postgresql.org/docs/17/explicit-locking.html).
- Les deux suppressions n’ont ni clé étrangère entrante ni déclencheur applicatif sur les tables de défis. Elles ne suppriment aucun coffre, appareil, utilisateur, session, demande, entrée ni enveloppe. Les effets métier sont distincts. Une opération `append` peut notamment appeler [`registry_append`](../supabase/migrations/20261226192745_clave_device_transactions.sql#L235), qui renouvelle les enveloppes et retire celle du seul destinataire révoqué lors d’une révocation.

## RLS et privilèges de la proposition

Les anciennes politiques restent présentes. Le dispositif change néanmoins.

- Lignes 4–13 et 27–41, huit politiques restrictives supplémentaires préservent la lecture du propriétaire, limitent les écritures clientes et réservent les canaux `clave:`. Aucune désactivation RLS ni suppression de politique existante. Le déclencheur d’inscription (96–109) n’agit que sur les insertions Auth futures comportant une empreinte conforme. Il ne régularise aucun compte existant.
- Lignes 71–77, 87–92 et 119–125, RLS activée et forcée sur les trois nouvelles tables. Lecture seule de l’origine pour `clave_registry_writer`. Sur les défis, ce rôle reçoit `SELECT`, `INSERT`, `DELETE` et `UPDATE` limité à `nonce` et `deadline`. RLS borne les lignes par compte, session et absence d’anonymat. Le nonce et la date sont des conditions des fonctions. RLS seule ne les impose pas.
- Les quatre fonctions d’émission et de consommation sont `SECURITY DEFINER` sous `clave_registry_writer`, sans connexion ni contournement RLS, avec `search_path = ''`. L’exécution est accordée à `clave_verifier` (234–238, 284–287). Ni le vérificateur ni les rôles `anon`, `authenticated`, `service_role` ne reçoivent d’accès direct aux défis. Les fonctions de contrôle de session et de capture de l’origine s’exécutent sous le propriétaire privilégié. La notification reste `SECURITY INVOKER`. Voir [RLS et rôles privilégiés](https://www.postgresql.org/docs/17/ddl-rowsecurity.html).
- Ligne 126, nouveau droit durable d’insertion sur `device_heads` pour l’écrivain. Ligne 129, le rôle de déploiement peut explicitement prendre `clave_verifier` sans héritage automatique. Les droits temporaires de prise du rôle écrivain et de création dans `clave_internal` sont retirés en fin de script (130–132, 288–290). L’installation doit se faire dans une transaction unique.
- L’identité SQL repose sur les informations validées puis injectées par le serveur. Le SQL n’authentifie pas lui-même les signatures des appareils. Un appel autonome de `take_challenge` par un vérificateur de confiance pourrait valider le retrait sans la vérification JavaScript. L’isolation constatée pour les clients suppose donc l’intégrité du vérificateur et de la connexion. Le [point d’entrée Edge](../supabase/functions/clave-gateway/index.ts#L18) part d’une connexion de plateforme privilégiée. Tester l’accès hébergé et privilégier à terme une connexion limitée au seul vérificateur.

## Preuves locales sur le fichier inchangé

Le [banc dédié](../tests/sql/challengeAudit.mjs) utilise des identités synthétiques, des signatures locales, le vrai code de la passerelle et des substituts locaux pour Auth et Realtime. PostgreSQL natif 17.12 et PGlite ont réussi les essais séquentiels. Seul PostgreSQL natif a servi à la concurrence. La version native est contrôlée par le banc.

| Scénario | Origine | Registre |
|---|---|---|
| Installation sur registre déjà peuplé | Neuf tables existantes comparées avant et après, aucune différence de données | Politiques antérieures conservées, ACL et attributs RLS des cinq tables sensibles comparées inchangés |
| Même nonce sur trois lignes, deux comptes et deux sessions pour le premier | Seule la session courante est touchée | Même résultat |
| Défi expiré ou nonce remplacé | 403, zéro retrait | 403, zéro retrait |
| Signature altérée | 403, aucune ligne retirée | 403, une ligne retirée puis restaurée |
| Session Auth passée à AAL1 malgré un jeton simulé AAL2 | 403, un retrait annulé | 403, un retrait annulé |
| Interruption simulée juste avant l’envoi de `COMMIT` | 503, défi et données restaurés | 503, défi et données restaurés |
| Deux requêtes simultanées | Une réponse 200, une 403, une seule création | Une réponse 200, une 403, une seule consommation |
| Rejeu et comparaison finale | 403, les deux autres défis subsistent, quatre insertions prévues | 403, les deux autres défis subsistent, aucune autre donnée modifiée par la lecture d’historique |

Le banc compare les données et le catalogue [avant et après installation](../tests/sql/challengeAudit.mjs#L67). Il ajoute ensuite, uniquement dans les bases jetables, deux témoins `AFTER DELETE` par ligne utilisant une [séquence non annulée par rollback](https://www.postgresql.org/docs/17/functions-sequence.html). Ils distinguent un retrait exécuté puis annulé d’un retrait jamais exécuté. Le [test RLS](../tests/sql/challengeAudit.mjs#L166) supprime par nonce commun sous le rôle écrivain dans une transaction annulée. Les [essais de refus et de restauration](../tests/sql/challengeAudit.mjs#L203) comparent les trois lignes. Le [test de concurrence](../tests/sql/challengeAudit.mjs#L136) suspend la première requête avant validation, constate le blocage de la deuxième via `pg_blocking_pids` et vérifie depuis une troisième connexion que les trois lignes sont toujours visibles.

## Correction recommandée, sans changement de schéma superflu

Conserver le retrait conditionnel du défi éphémère. Un champ `consumed_at` exigerait une mise à jour atomique avec `consumed_at IS NULL`, un nouveau droit de colonne et une remise à zéro lors de la réémission. Le prochain défi remplacerait tout de même la trace. Conserver un historique durable demanderait un objectif d’audit, une durée de rétention et une structure distincte. Un marqueur écrit trop tôt présenterait le même problème d’ordre.

1. Garder le verrou par compte ou par tête. Verrouiller ensuite la ligne du défi valide avec `SELECT … FOR UPDATE`, sans la retirer.
2. Effectuer les validations de session, de signature et d’action. Pour l’origine, traiter aussi le succès idempotent qui revient actuellement ligne 217. Pour le registre, dissocier la lecture des clés de la consommation après autorisation et réussite de l’opération, y compris les lectures.
3. Avant `COMMIT`, dans la même transaction, recontrôler la session et appliquer le `DELETE` ciblé avec le même compte, la même session, le coffre si applicable, le nonce et la date limite. Exiger exactement une ligne, sinon lever une erreur et tout annuler.
4. Rejouer les tests en exigeant zéro retrait même provisoire sur signature ou session invalide. Conserver les tests de concurrence, de reprise et de refus de rejeu. Ne pas appliquer la version soumise entre-temps.

## État de la reprise avant cet audit

| Version distante vérifiée | Résultat |
|---|---|
| [20261220193234](../supabase/migrations/20261220193234_clave_cloud_vaults.sql) | Coffres déjà présents dans le schéma, migration conservée sans réexécution. |
| [20261226184431](../supabase/migrations/20261226184431_clave_device_registry.sql) | Registre déjà déployé. Le connecteur reçoit un nom et un SQL, puis Supabase attribue la version à l’application. L’ancien préfixe local `20261226144307` a été aligné sur l’historique. Texte identique, 8 544 octets, SHA-256 `338d3bd7d2488bea41bae48e85c5d5d148b34180bbd0fd2df8df0df401db9348`. Aucun rejeu. |
| [20261226192745](../supabase/migrations/20261226192745_clave_device_transactions.sql) | Seule nouvelle migration appliquée pendant la reprise, avant la pause. Texte identique à la [proposition](propositions/clave_device_transactions.sql), 15 936 octets, SHA-256 `6dcf1ce43f6b8c4495cbeb4cccc2ce40704623f6078ac84aadd84108d5eb07fd`. Le préfixe local provisoire `20261226192442` a été aligné sur le numéro attribué. |

Aucun changement manuel de l’historique distant. La [variante refusée](../supabase/archives/20261226144308_clave_device_transactions.sql) retirait toutes les enveloppes d’un coffre pour les recréer à chaque approbation ou révocation. Elle est conservée à l’identique hors des migrations actives. L’[audit initial](phase-3-3b-deploiement-supabase.md) relate cette étape antérieure. Le [contrôle de l’ordre et des empreintes](../tests/sql/migrations.mjs) distingue les trois migrations appliquées, la passerelle locale en attente et les [sauvegardes écartées](../supabase/en_attente/20261226165458_clave_daily_backups.sql). Ne pas lancer d’application globale des migrations.

**Contrôle distant des transactions.** Les cinq tables du registre et `public.clave_vaults` conservent RLS activée et forcée. La lecture du coffre par le propriétaire non anonyme est maintenue. Les rôles internes n’ont ni connexion, ni contournement RLS. Le rôle écrivain dispose de la mise à jour des seules colonnes `distribution_seq`, `kem`, `nonce` et `ciphertext` des enveloppes. Pour une suppression, la politique de compte se cumule avec `envelope_delete_revoked_only`, qui exige sur le même compte, coffre et destinataire une révocation effective et un rôle nul. Les trois fonctions `registry_append`, `registry_history` et `registry_batch` sont en droits de l’écrivain avec chemin de recherche vide, accessibles au vérificateur. Les auxiliaires `device_fields` et `device_bytes` sont en droits de l’appelant et privés. Le contrôle a porté sur le catalogue et les compteurs, sans lecture des contenus personnels. Aucun utilisateur ni coffre au dernier relevé. Aucun parcours positif avec un compte réel.

**Tests locaux de la reprise.** [Comparaison des versions](../tests/sql/transactionsAudit.mjs), [registre](../tests/sql/registry.mjs), [premier appareil](../tests/sql/bootstrap.mjs) et [intégration](../tests/sql/phase332.mjs) sur des bases jetables. Installation à neuf et sur registre peuplé, contrôle des droits effectifs, isolation de deux comptes, refus de suppression d’une enveloppe active, refus d’écriture sur les colonnes d’identité, lot incomplet, rotation, rejeu, erreur tardive et annulation intégrale. A approuvant B a produit une mise à jour de A et une insertion de B, sans retrait. B révoquant A a produit une mise à jour de B et le seul retrait de A. Les révocations simultanées ont été sérialisées sur PostgreSQL natif. Ces essais ne prouvent pas la capacité d’un appareil réel à ouvrir sa nouvelle enveloppe.

**Suite bloquée.** Aucune fonction Edge déployée ni test HTTP distant de la passerelle. Pas de compte créé, de premier administrateur initialisé, de changement de secret, de bucket ou de service payant. Les sauvegardes restent en attente sur Free. Après correction et requalification, vérifier à nouveau l’historique, le schéma et les permissions, puis tester séparément la fonction hébergée. Attendre la capture effective de l’origine à l’inscription avant de créer le compte réel.

**Conclusion — migration de passerelle à corriger avant application.**
