# Clave Cloud 3.3C — Contrôle après suppression du compte de test

**26 décembre 2026, projet `app-mdpClave` (`bpedafhgfqaqunldmoxi`). Aucune ligne à nettoyer dans le périmètre contrôlé. Attendre la mise en place de l’origine avant toute nouvelle inscription.**

L’utilisateur a indiqué avoir déjà supprimé le compte dans Authentication → Users. Le décompte direct sur `auth.users` donne zéro utilisateur, y compris si l’on compte les suppressions logiques. Ce constat confirme l’absence actuelle du compte. Il ne date pas la suppression et ne permet pas de l’attribuer à un opérateur.

## Résultats en lecture seule

Les contrôles ont utilisé le connecteur Supabase et des requêtes `SELECT` sur le projet indiqué. Le rôle de consultation `postgres` dispose de `BYPASSRLS`. Les compteurs ne se limitent donc pas aux lignes visibles pour un utilisateur connecté. Aucun contenu de coffre, identifiant de session, jeton, facteur, clé ou enveloppe n’a été extrait.

| Relation | Lignes | Lignes sans utilisateur correspondant |
|---|---:|---:|
| `auth.users` | 0 | Sans objet |
| `auth.identities` | 0 | 0 |
| `auth.sessions` | 0 | 0 |
| `auth.mfa_factors` | 0 | 0 |
| `public.clave_vaults` | 0 | 0 |
| `clave_internal.device_heads` | 0 | 0 |
| `clave_internal.devices` | 0 | 0 |
| `clave_internal.device_entries` | 0 | 0 |
| `clave_internal.device_requests` | 0 | 0 |
| `clave_internal.device_envelopes` | 0 | 0 |

La comparaison par jointure externe sur `auth.users.id` a porté sur les colonnes `user_id` ou `owner_id`. Aucun enrôlement ouvert, expiré ou décidé ne subsiste. Les décomptes de `auth.mfa_challenges`, `auth.mfa_amr_claims`, `auth.one_time_tokens` et `auth.refresh_tokens` sont aussi tous nuls.

Les tables `clave_internal.device_origins`, `origin_challenges` et `device_challenges` **n’existent pas** sur ce projet. Aucun compteur ne peut être produit pour elles. Les défis de transport de Clave sont distincts des défis MFA gérés par Auth.

## Dépendances constatées dans PostgreSQL

Les seules références directes à `auth.users` dans les schémas `public` et `clave_internal` proviennent de `clave_vaults` et de `device_heads`. Les neuf clés étrangères des six tables Clave sont validées, avec suppression en cascade dans le sens parent → enfant. Aucun déclencheur interne inactif sur ces six tables.

| Parent | Dépendances |
|---|---|
| `auth.users` | Coffre et tête du registre par propriétaire |
| `device_heads` | Appareils du même propriétaire et du même coffre |
| `devices` | Entrées de l’acteur, demandes du candidat, enveloppes du destinataire |
| `device_entries` | Demandes par séquences d’origine et de décision, enveloppes par séquence de distribution |

Cette structure est compatible avec la disparition des dépendances après suppression du parent. Les compteurs actuels ne permettent pas de savoir si le compte avait effectivement de telles dépendances. Les essais de cascade ont porté exclusivement sur des bases locales jetables.

## Limites et décision

Aucun UUID attribuable à l’ancien compte n’a été trouvé dans les rapports Markdown du dépôt ni fourni dans la demande. L’identifiant de projet, l’UUID du protocole et les identifiants synthétiques des tests n’identifient pas cet utilisateur. La vérification est globale. Elle ne reconstitue ni l’historique individuel, ni les journaux de conservation de la plateforme, ni l’état du trousseau sur l’ordinateur.

Aucun résidu observé ne bloque une inscription. Aucune suppression, création de compte, réutilisation de session ou modification de registre n’a été effectuée sur Supabase. Si des lignes apparaissent entre les deux phases, vérifier leur propriétaire et les liens entre tables avant toute conclusion. Une ligne appartenant à un nouveau compte ne doit pas être assimilée à un résidu.

Le blocage est indépendant du nettoyage. Sans le déclencheur `clave_device_origin` sur `auth.users`, l’inscription ne figerait pas l’empreinte du premier ordinateur. Voir le [contrôle de déploiement](phase-3-3c-deploiement-edge-gateway.md) puis la [procédure différée](phase-3-4-amorcage-premier-compte.md).
