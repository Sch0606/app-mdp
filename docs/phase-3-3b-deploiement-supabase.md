# Clave Cloud 3.3B — Déploiement interrompu et audit de la deuxième migration

> Document historique. Le [rapport de reprise et d’audit de la passerelle](phase-3-3b-reprise-et-audit-passerelle.md) précise les versions effectivement appliquées et celles à écarter. Les liens ci-dessous suivent les fichiers déplacés.

Le 26 décembre 2026, seule la première des trois migrations prévues a été appliquée. **Ne pas accepter le SQL initial en l’état.** La passerelle et le déclencheur d’inscription ne sont pas installés. Une inscription maintenant créerait un compte sans capture de l’identité initiale. Aucun utilisateur ou coffre à supprimer.

## Projet et inventaire

La cible contrôlée est `app-mdpClave`, référence `bpedafhgfqaqunldmoxi`, région `eu-west-1`, PostgreSQL 17.12.0.010, offre Free. La situation a changé depuis le [relevé précédent](audit-supabase-2026-12-26.md). Avant déploiement, les décomptes de comptes, identités, facteurs, sessions, coffres et objets Storage étaient déjà nuls. Aucun compte n’a été créé, réutilisé ou supprimé. Les relations Clave vers `auth.users` ont une suppression en cascade. Aucun résidu observé.

La lecture des paramètres publics confirme que seul le fournisseur e-mail est actif, avec inscription ouverte, confirmation obligatoire et accès anonyme désactivé. Le tableau de bord affiche le TOTP activé, six chiffres et 3 600 secondes pour les codes e-mail, le modèle de confirmation avec `{{ .Token }}`, le sujet de récupération Clave et le serveur SMTP Resend sur le port 465. Le domaine `auth.clave.fr` figure dans le relevé Resend. Le corps complet du modèle de récupération n’a pas pu être reconfirmé. Aucun essai d’envoi, d’OTP ou de TOTP réel.

| Fichier local | État distant vérifié |
|---|---|
| `20261220193234_clave_cloud_vaults.sql` | Déjà présent sous la même version. Pas de nouvelle exécution. |
| `20261226144307_clave_device_registry.sql` | Appliqué une fois, version distante **20261226184431** attribuée à `clave_device_registry`. Les suspensions transitoires de la lecture du propriétaire et de Realtime ont été retirées avant le déploiement. |
| `20261226144308_clave_device_transactions.sql` | Application refusée, absent de l’historique. Aucun des cinq objets fonctionnels défini par ce fichier n’est présent. |
| `20261226165457_clave_gateway.sql` | Non soumise. Dépend des deux premières. |
| `20261226165458_clave_daily_backups.sql` | Non soumise. Dépendances et disponibilité non garanties. |

La chronologie locale et les versions émises par le connecteur diffèrent. Comparer les noms, contenus, objets et versions avant toute reprise. Ne pas lancer un envoi global des migrations. Ne pas rejouer le registre et ne pas modifier la table d’historique pour masquer l’écart. Aligner les noms locaux et les références du banc sur l’historique effectif avant une automatisation par la CLI.

### Contrôles sur le serveur

La table `public.clave_vaults` conserve sa clé primaire `owner_id`, sa référence à Auth et ses contraintes sur la version positive et le chiffré non vide. RLS reste activée et forcée. La seule politique est `clave_read_own_vault` pour la lecture par `authenticated`, limitée au propriétaire non anonyme. Ni `anon`, ni `authenticated`, ni `service_role` ne disposent d’écriture directe. Les deux nouveaux rôles n’ont aucun droit sur le coffre, y compris en écriture par colonne.

Le déclencheur préexistant `clave_vault_changed` et la politique `clave_receive_own_changes` restent inchangés. Le signal historique privé a une charge utile vide. Aucune publication Postgres Changes de la table et aucun réglage global Realtime modifié. Les fonctions présentes dans `clave_internal` sont `notify_vault_change`, `claims` et `account_id`. La délégation de l’accès au schéma Auth n’est pas disponible pour le propriétaire hébergé. Les deux dernières fonctions lisent les déclarations de session que le vérificateur doit fixer dans sa transaction.

| Table privée | Contraintes validées | Index valides | Lignes |
|---|---:|---:|---:|
| `device_heads` | 9 | 3 | 0 |
| `devices` | 13 | 3 | 0 |
| `device_requests` | 10 | 5 | 0 |
| `device_entries` | 9 | 3 | 0 |
| `device_envelopes` | 6 | 2 | 0 |

RLS est activée et forcée sur les cinq tables. Chacune a une politique `registry_account` réservée à `clave_registry_writer`, par propriétaire non anonyme. Aucun droit direct de lecture ou d’écriture pour les trois rôles de l’API ou pour `clave_verifier`. Les rôles internes sont sans connexion, sans héritage et sans contournement de RLS. Les deux appartenances administratives de `postgres` observées sont accordées par `supabase_admin` avec `ADMIN TRUE`, `INHERIT FALSE` et `SET FALSE`. Aucun droit de création dans le schéma pour les deux rôles internes. Le contrôle distant porte sur les définitions et permissions. Les scénarios réels à deux comptes ont exclusivement utilisé des bases locales synthétiques.

## Audit intégral du SQL signalé

Le [fichier proposé à Supabase (archive refusée)](../supabase/archives/20261226144308_clave_device_transactions.sql) de 255 lignes a été relu et comparé au texte soumis. Son SHA-256 local est `6F48261A582083A8C5B2CBD8D4B7E3327BFDCBA351533F99A49DE8FF82E8794D`. L’original est conservé. Le message générique du tableau de bord ne donne pas la règle exacte qui a déclenché l’alerte.

**Aucun DROP, aucun TRUNCATE, aucun UPDATE sans WHERE et aucun DELETE sans WHERE.** Un seul DELETE est présent, ligne 220, dans le corps de `registry_append`. Aucun DML sur les données applicatives n’est exécuté à l’installation. Pas de bloc anonyme, d’appel à `registry_append`, de SQL dynamique, de changement de politique ou de désactivation de RLS dans ce fichier.

### Effets immédiats de l’installation

- Lignes 4 à 7. Le rôle de migration obtient temporairement le rôle écrivain, lequel reçoit CREATE sur le seul schéma interne. SET ROLE lui attribue la propriété des fonctions. Le retrait du droit EXECUTE par défaut de PUBLIC pour les futures fonctions créées par cet écrivain est persistant. Il ne concerne pas les objets déjà créés par d’autres rôles.
- Lignes 11 à 31. `device_bytes` et `device_fields` valident la structure, sous les droits de l’appelant.
- Lignes 35 à 65. `registry_history` renvoie les entrées du compte et du coffre. `registry_batch` contrôle la tête et l’appareil actif, puis lit tout le lot chiffré courant. Le verrou FOR SHARE évite une modification concurrente de la tête pendant la lecture. Aucune de ces fonctions ne signe une demande.
- Lignes 70 à 240. `registry_append` définit les transitions futures décrites ci-dessous. Les trois fonctions de registre sont SECURITY DEFINER avec chemin de recherche vide, sous le rôle écrivain soumis à RLS. La passerelle doit authentifier, vérifier les signatures et consommer le défi. La fonction SQL seule ne vérifie pas ECDSA et n’établit pas l’origine fiable des déclarations. Ne donner ce rôle à aucun client.
- Lignes 242 à 255. Retrait des droits d’exécution publics et des rôles API sur les cinq fonctions. Le vérificateur reçoit uniquement les trois fonctions de registre. Retour au rôle de déploiement et retrait de CREATE et de l’appartenance temporaire. Ces REVOKE modifient des droits, sans supprimer d’objet. Vérifier les appartenances par donneur et leurs options avant et après. L’ensemble doit rester dans une transaction unique.

### Opérations futures dans registry_append

Toutes les tables du tableau sont dans `clave_internal`. Les lignes 94 à 127 verrouillent la tête du compte, du projet et du coffre, puis contrôlent le parent, la séquence, la génération et le temps signé. Le FOR UPDATE de la ligne 96 prend un verrou de ligne sans réécrire la tête.

| Lignes | Cible et filtre | Effet et raison |
|---|---|---|
| 144–146 | `device_requests`, compte, coffre, candidat, demande ouverte échue | Clôturer la demande expirée avant un nouvel essai. |
| 147–155 | `devices`, conflit sur compte, coffre et appareil, mêmes clés et aucune autorisation ou révocation | Insérer le candidat ou ajuster son nom et sa plateforme. Le DO UPDATE a son propre WHERE. |
| 170–178 | `device_entries`, puis `device_requests` pour Request | Ajouter la transition signée et le nonce daté. Aucun effacement de journal. |
| 189–193 | `device_requests`, compte, coffre, candidat, décision absente et délai valide | Accepter ou refuser une demande. L’index partiel limite à une demande ouverte par candidat. |
| 195–199 | `devices`, compte, coffre, candidat jamais autorisé ni révoqué | Attribuer le rôle demandé et la première génération après Grant. |
| 203–204 | `devices`, compte, coffre, acteur | Renommer uniquement son propre appareil actif. |
| 207–210 | `devices`, compte, coffre, cible active distincte de l’acteur | Dater la révocation et retirer le rôle. L’identité et le journal sont conservés. |
| 211–212 | `device_requests`, compte, coffre, toutes les décisions nulles | Invalider **toutes** les demandes encore ouvertes du coffre après rotation, y compris celles d’autres candidats. Les candidats doivent recommencer. Conforme à la transition Revoke du client Rust. |
| 215–232 | `device_envelopes`, compte et coffre | Remplacer le lot lors d’une approbation ou d’une révocation. Le DELETE ligne 220 ne distingue ni destinataire ni numéro de distribution. |
| 234–235 | `devices`, compte, coffre, acteur | Actualiser la dernière activité. |
| 236–238 | `device_heads`, compte et coffre verrouillés | Avancer le numéro, l’empreinte, la génération et la référence au dernier lot. |

L’instruction exacte est la suivante.

```sql
delete from clave_internal.device_envelopes where owner_id = h.owner_id and vault_id = p_vault;
```

Elle retire toutes les anciennes enveloppes de ce coffre avant de vérifier chaque nouvelle enveloppe. Les clés étrangères vont des enveloppes vers les appareils et les entrées. Le contrôle distant confirme zéro référence entrante et zéro déclencheur utilisateur sur cette table. Aucun chemin de suppression vers `clave_vaults`, aucune modification d’Auth, du coffre local ou de ses données. Les suppressions en cascade provenant d’une suppression Auth sont un autre mécanisme, absent de ce fichier.

Une erreur de validation ou d’insertion annule la transaction. Un lot accepté et pourtant indéchiffrable par un destinataire demeure un risque de perte d’accès après validation. Les contrôles serveur portent sur les signatures, l’engagement, les destinataires, les tailles et les droits. Le serveur ne peut garantir l’ouverture de chaque enveloppe. Aucune suppression ne retire une ancienne clé déjà copiée sur un poste. La révocation doit s’accompagner de la rotation effective du secret côté client. Voir les [transactions PostgreSQL 17](https://www.postgresql.org/docs/17/tutorial-transactions.html), [les fonctions SECURITY DEFINER](https://www.postgresql.org/docs/17/sql-createfunction.html) et [les politiques de ligne](https://www.postgresql.org/docs/17/ddl-rowsecurity.html).

## Proposition de remplacement et résultats

La [version corrigée complète](propositions/clave_device_transactions.sql) est hors du dossier des migrations. Son SHA-256 est `6DCF1CE43F6B8C4495CBEB4CCCC2CE40704623F6078AC84AADD84108D5EB07FD`. Elle remplace la deuxième migration en cas de reprise. Ne jamais appliquer les deux variantes.

- Grant met à jour les enveloppes des appareils actifs et insère celle du nouveau destinataire. Aucune suppression.
- Revoke met à jour les enveloppes des appareils restants, puis supprime uniquement celle du destinataire révoqué. La clé primaire, le compte, le coffre et le numéro du lot précédent bornent l’effet à une ligne. Toute absence ou incohérence provoque une exception. Une politique RLS restrictive supplémentaire interdit au rôle écrivain d’effacer une enveloppe d’appareil actif.
- L’écrivain reçoit UPDATE uniquement sur `distribution_seq`, `kem`, `nonce` et `ciphertext`. Le nouveau droit permet d’écraser des données chiffrées. Il ne doit jamais être délégué à la passerelle ou à un rôle de l’API. Les identifiants restent fixes. La politique de suppression ne protège pas contre un écrasement par l’écrivain lui-même.
- Une variante sans DELETE devrait conserver les anciennes lignes ou neutraliser leur contenu. La première allonge la conservation de données cryptographiques et impose une gestion d’historique. La seconde perd tout de même les anciens octets. La suppression ciblée respecte le modèle actuel d’un seul lot. Si toute suppression est exclue, garder la révocation et la distribution désactivées en attendant une autre décision de conservation.

Sur PostgreSQL 17.12 local, deux comptes isolés et deux appareils A et B pour le premier compte ont permis de mesurer les opérations réelles.

| Scénario | Original | Proposition |
|---|---|---|
| A approuve B | Retrait de A, insertion de A et B | Mise à jour de A, insertion de B |
| B révoque A | Retrait de A et B, insertion de B | Mise à jour de B, retrait de A |
| Suppression directe simulée par l’écrivain sur une enveloppe active, puis annulation | 1 ligne touchée | 0 ligne touchée |
| Échec forcé après renouvellement du lot, avant mise à jour de la tête | Six tables identiques avant et après annulation | Même résultat |
| Deux révocations opposées simultanées | Attente et refus de la seconde | Même résultat |

Le [banc de comparaison](../tests/sql/transactionsAudit.mjs) emploie les vecteurs publics synthétiques de Rust et une base jetable. Les [essais du registre](../tests/sql/registry.mjs) couvrent les doublons, lots incomplets, droits, rejeux et concurrence. Le second compte et les deux coffres synthétiques sont restés inchangés après distribution. Aucune garantie de déchiffrement ne découle de ces seules vérifications.

## Procédure de reprise

1. Maintenir les inscriptions de test en attente, sans modifier la configuration Auth. Recontrôler le projet, les deux migrations présentes, les rôles, les objets, les compteurs et les RLS. En cas de nouvelles données, suspendre toute écriture et définir la reprise avant intervention.
2. Choisir une seule variante. Refaire la comparaison du SQL et les essais sur PostgreSQL 17.12 avec les mêmes droits. Appliquer uniquement la deuxième migration retenue dans une transaction. En cas de refus, d’erreur ou d’incertitude réseau, relire l’historique et les objets avant toute nouvelle tentative. Ne pas supprimer de table ni rejouer le registre.
3. Vérifier les cinq fonctions, les autorisations, les deux rôles, la nouvelle politique restrictive si retenue, les compteurs et la lecture propriétaire. Après un changement validé, privilégier une correction additive si nécessaire. Une transaction validée ne se défait pas par un ROLLBACK ultérieur.
4. Auditer séparément la troisième migration, notamment le déclencheur Auth et la consommation des défis. Ne pas confondre son contenu avec celui analysé ici. Ne déployer la passerelle qu’après contrôle de toutes ses dépendances.
5. Pour la première révocation réelle, vérifier que l’administrateur restant sait ouvrir son enveloppe et conserver le secret de nouvelle génération avant de soumettre. Contrôler ensuite la chaîne, l’accès effectif des survivants et le refus du poste révoqué. Si la réponse est perdue, relire la tête avant toute nouvelle action.

### Passerelle en attente

Aucune Edge Function n’était présente à l’inventaire. Aucun déploiement ni test HTTP distant de `clave-gateway` n’a eu lieu. Le prototype local utilise les paramètres hébergés `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEYS` ou `SUPABASE_ANON_KEY` pour la validation Auth et `SUPABASE_DB_URL` pour PostgreSQL. Il n’utilise pas de clé service_role. Le compte SQL de plateforme est privilégié avant SET LOCAL ROLE. L’isolation offerte par ce changement de rôle ne remplace pas un identifiant dédié en cas de compromission du code serveur. Revoir cet accès avant publication et préférer un compte de connexion limité au vérificateur. Les secrets, le TLS, le rôle et la connectivité restent à vérifier dans le runtime hébergé. Aucune écriture de coffre, planification, création de bucket ou activation payante.
