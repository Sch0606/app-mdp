# Clave Cloud 3.6 — Architecture Realtime privée

## De la publication à la fusion

A publie son document CLS6 par la [passerelle](../supabase/functions/clave-gateway/gateway.js). La transaction de [synchronisation](../supabase/migrations/20261226222648_clave_vault_sync.sql) vérifie la session, le défi, le membre, la tête, l’époque, la base et la révision suivante. Une publication concurrente rejetée ne touche pas la ligne. Le déclencheur existant `clave_vault_changed`, après insertion ou mise à jour de `public.clave_vaults`, appelle `clave_internal.notify_vault_change()`. B reçoit une indication et demande le dernier état à la passerelle. Les mêmes contrôles et la même fusion causale s’appliquent dans les deux sens.

Le [choix Broadcast](https://supabase.com/docs/guides/realtime/subscribing-to-database-changes) permet de construire un événement indépendant de la ligne. Postgres Changes nécessiterait de publier les changements de la table, dont le document peut atteindre 4 Mio. Clave n’a besoin que d’un réveil par propriétaire. Aucun ajout à une publication de réplication des coffres, aucune diffusion de NEW ou OLD, aucune Presence et aucune lecture de l’historique Broadcast.

## Transaction et contenu

La [migration 3.6](../supabase/migrations/20261226233330_clave_private_realtime.sql) conserve le déclencheur unique et son mode invocateur. La fonction s’arrête si une mise à jour ne fait pas progresser la révision. Elle appelle `realtime.send` avec le drapeau privé, le sujet `clave:<UUID du propriétaire>`, le nom `vault_changed` et un seul champ applicatif, par exemple `{"revision":"9007199254740993"}`. L’installation auditée ajoute un champ `id` UUID aléatoire. La révision reste une chaîne décimale canonique, positive, plafonnée à 9223372036854775807. Le client accepte aussi le signal historique vide. Les seuls éléments applicatifs tolérés sont la révision et cet identifiant.

Le [Broadcast depuis PostgreSQL](https://supabase.com/docs/guides/realtime/broadcast) insère une ligne dans `realtime.messages` dans la transaction courante. Sur ce projet, la définition de `realtime.send` confirme cet INSERT et l’ajout de l’UUID. La [réplication logique PostgreSQL 17](https://www.postgresql.org/docs/17/logicaldecoding-output-plugin.html#LOGICALDECODING-OUTPUT-PLUGIN-CALLBACKS) transmet les changements validés. Une annulation, y compris au contrôle différé `clave_document_epoch`, annule aussi le message. `clave_vault_epoch` continue de protéger la rotation. La publication peut réussir sans livraison. La fonction Supabase intercepte notamment une erreur d’insertion et produit un avertissement. Une panne ou un événement manqué sur une connexion apparemment saine peuvent donc retarder la mise à jour jusqu’à la prochaine reprise, publication, reconnexion ou synchronisation manuelle.

Le sujet révèle un identifiant technique de compte. Le moment et le numéro des modifications restent observables par le service et les abonnés admis. Ni chiffré, ni empreinte du document, ni fiche, note, TOTP, clé, enveloppe, nonce de défi ou signature ne transitent dans l’événement. Les métadonnées n’autorisent aucune opération et ne modifient jamais le témoin durable.

## Autorisation et révocation

`realtime.messages` avait déjà RLS active. Aucune instruction de modification de la table système. Les politiques sont cumulatives.

| Politique | Effet |
| --- | --- |
| `clave_receive_own_changes` | Lecture Broadcast pour un utilisateur authentifié non anonyme, avec correspondance entre le sujet demandé, celui de la ligne et son propre UUID. |
| `clave_bound_channel` | Frontière restrictive du préfixe Clave pour `anon` et `authenticated`, même si un autre produit ajoute une règle permissive. |
| `clave_registered_session` | Nouvelle restriction pour `authenticated`. Vérifie la session AAL2 active, son propriétaire et l’existence de la tête du registre pour ce propriétaire. |
| `clave_server_only`, `clave_no_client_rewrite`, `clave_no_client_delete` | Interdisent au client d’émettre, réécrire ou retirer les messages Clave. |

Une tête de registre identifie un coffre logique unique par propriétaire, même avant sa première publication. La fonction booléenne sans argument `clave_internal.owns_realtime_channel()` emploie `auth.uid()`, `realtime.topic()` et le prédicat existant `session_active()`. Le mode définisseur, avec chemin de recherche vide, borne l’accès interne aux tables protégées. Seul `authenticated` reçoit le droit d’exécution nécessaire à la politique. Le schéma reste inaccessible directement au client. Aucun identifiant d’appareil fourni par un client ne participe à cette décision.

La session Supabase ne contient aucune liaison fiable avec la clé d’un appareil du registre. Un détenteur d’une session AAL2 encore valide du propriétaire peut observer les métadonnées même sans appareil autorisé. Les [autorisations Realtime sont mises en cache](https://supabase.com/docs/guides/realtime/authorization). Une révocation ne ferme donc pas instantanément un client tiers. Le client Clave contrôle le registre signé et ouvre sa propre enveloppe avant abonnement, recontrôle à la reconnexion et ferme le canal dès le refus. Toute lecture ou publication via la passerelle conserve la preuve de possession, la vérification du JWT et les contrôles transactionnels. La rotation atomique protège les nouvelles révisions. Une copie antérieure déjà détenue reste lisible par son ancien détenteur.

La politique 3.5 autorisant au propriétaire non anonyme la lecture directe des seuls octets chiffrés dans `public.clave_vaults` reste en place. Elle n’ouvre aucune enveloppe. Un détenteur de session révoqué comme appareil peut donc encore obtenir des octets opaques via cette voie. L’audit indépendant du transport et le durcissement du rôle de connexion de plateforme restent ouverts.

Le client exige le mode privé. Un canal public homonyme, si le projet en autorise, constitue un espace de diffusion distinct. Le sélecteur global des canaux publics est resté inchangé. Le connecteur utilisé ne fournit pas sa valeur. La disponibilité du service et le refus d’un accès privé sans session ont été contrôlés directement. Voir les [résultats](phase-3-6-tests-realtime.md).
