# Mesures initiales de synchronisation par Internet avec Supabase

Cette page conserve les mesures avant optimisation. Consultez le
[comparatif des 35 actions](optimisation-synchronisation.md) pour les résultats actuels.

Le 27 décembre 2026, sur deux profils Windows simulés, le nouvel accès est
apparu dans la seconde fenêtre **7,72 s après le clic sur « Enregistrer »**.
Le [test entièrement local](latence-synchronisation.md) donnait 153 ms en médiane
sur onze essais. Les deux mesures comprennent le rendu de la ligne.

Les 35 modifications ont atteint le second coffre, sans actualisation manuelle.
Le délai médian de coffre à coffre est de **7,69 s**, avec un minimum
de 7,37 s et un maximum de 8,94 s. La moyenne est de 7,77 s.

## Détail des mesures

La série complète comprend une mesure par action sur le projet hébergé. Les quatre premières
colonnes de durée sont en secondes. La dernière indique la médiane des onze essais
locaux, en millisecondes. Les chiffres sont arrondis indépendamment.

- **Total** couvre l’écriture sur le premier profil jusqu’à l’application de la révision sur le second.
- **Envoi** comprend l’écriture locale, les contrôles du registre, la lecture et la publication confirmée par le serveur.
- **Signal à** indique l’instant où le second appareil reçoit le message Realtime, depuis le début de l’action. Cette colonne ne s’ajoute à aucune durée.
- **Réception** comprend l’attente éventuelle du signal, les contrôles du destinataire, le téléchargement et l’écriture chiffrée. Le canal peut déjà avoir reçu le signal au moment où l’envoi se termine.
- Le tableau exclut le rendu, la saisie et les confirmations. La mesure du clic à l’affichage ci-dessus couvre le même ajout que la première ligne.

| Action | Total (s) | Envoi (s) | Signal à (s) | Réception (s) | Local (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Ajouter un accès | 7,69 | 4,45 | 4,46 | 3,24 | 128 |
| Renommer l’accès | 7,51 | 4,31 | 4,30 | 3,20 | 118 |
| Modifier l’identifiant | 7,40 | 4,26 | 4,26 | 3,14 | 116 |
| Changer le mot de passe | 7,54 | 4,26 | 4,26 | 3,28 | 118 |
| Modifier l’adresse du site | 7,37 | 4,21 | 4,20 | 3,16 | 112 |
| Modifier l’icône | 7,54 | 4,27 | 4,27 | 3,27 | 112 |
| Modifier les notes | 8,92 | 4,62 | 4,62 | 4,29 | 112 |
| Ajouter une clé TOTP | 7,84 | 4,48 | 4,47 | 3,37 | 109 |
| Retirer la clé TOTP | 7,52 | 4,24 | 4,22 | 3,28 | 110 |
| Ajouter aux favoris | 7,98 | 4,73 | 4,73 | 3,25 | 111 |
| Retirer des favoris | 7,57 | 4,32 | 4,33 | 3,25 | 107 |
| Enregistrer la dernière consultation | 7,74 | 4,38 | 4,34 | 3,36 | 110 |
| Créer une étiquette | 8,36 | 4,80 | 4,80 | 3,56 | 107 |
| Changer sa couleur | 8,02 | 4,29 | 4,71 | 3,74 | 107 |
| Associer une étiquette à un accès | 7,76 | 4,44 | 4,43 | 3,31 | 109 |
| Retirer l’étiquette de l’accès | 7,87 | 4,50 | 4,51 | 3,36 | 109 |
| Associer deux étiquettes | 7,76 | 4,47 | 4,46 | 3,28 | 104 |
| Renommer une étiquette | 7,67 | 4,36 | 4,36 | 3,30 | 109 |
| Fusionner deux étiquettes | 7,66 | 4,41 | 4,40 | 3,25 | 104 |
| Supprimer une étiquette utilisée | 7,80 | 4,30 | 4,29 | 3,50 | 107 |
| Restaurer une version de l’historique | 7,61 | 4,38 | 4,37 | 3,23 | 111 |
| Mettre un accès à la corbeille | 7,54 | 4,27 | 4,26 | 3,27 | 109 |
| Restaurer l’accès | 7,84 | 4,38 | 4,38 | 3,46 | 106 |
| Supprimer à nouveau l’accès restauré | 7,82 | 4,42 | 4,42 | 3,40 | 105 |
| Supprimer définitivement l’accès | 8,94 | 5,38 | 5,38 | 3,57 | 106 |
| Créer une catégorie vide | 8,12 | 4,64 | 4,64 | 3,49 | 99 |
| Importer deux accès ensemble | 7,59 | 4,28 | 4,28 | 3,30 | 103 |
| Fusionner les deux doublons | 7,60 | 4,30 | 4,30 | 3,30 | 102 |
| Renommer la catégorie | 7,57 | 4,27 | 4,27 | 3,31 | 103 |
| Mettre la catégorie et son contenu à la corbeille | 7,73 | 4,27 | 4,26 | 3,46 | 101 |
| Restaurer la catégorie et son contenu | 7,69 | 4,25 | 4,26 | 3,44 | 101 |
| Supprimer à nouveau la catégorie restaurée | 7,73 | 4,30 | 4,29 | 3,43 | 101 |
| Supprimer définitivement la catégorie | 7,53 | 4,28 | 4,28 | 3,25 | 101 |
| Vider la corbeille | 7,61 | 4,32 | 4,32 | 3,29 | 100 |
| Restaurer la sauvegarde déjà vérifiée | 7,65 | 4,20 | 4,20 | 3,45 | 101 |

## Où passe le temps ?

La médiane à l’envoi est de **4,32 s**. La partie restante prend
**3,30 s** en médiane. Ces deux médianes sont calculées séparément.

Dans cette première version, chaque profil demande l’historique du registre,
les enveloppes et la version du coffre. Le profil émetteur publie en plus la nouvelle
version. Chaque opération signée est précédée d’un défi. Cela représente huit
appels HTTPS à la passerelle côté émetteur et six côté destinataire. Voir
[les requêtes signées](../src-tauri/src/cloud/devices/gateway.rs) et
[la boucle de synchronisation](../src-tauri/src/cloud/devices/sync.rs).

Le signal Realtime est arrivé **4,33 s** après le début de l’action en médiane.
Sur 34 actions sur 35, le signal et l’accusé de publication sont arrivés à moins
de 40 ms l’un de l’autre. Le signal est même arrivé le premier 27 fois. Le plus
grand décalage, 423 ms, concerne le changement de couleur d’une étiquette.
Ces écarts entre deux arrivées ne mesurent pas la latence réseau à sens unique.

### Vérification côté Supabase

Les 490 derniers appels à la fonction du compte jetable correspondent aux
35 étapes à 14 appels. Les journaux `function_edge_logs` donnent les résultats
suivants pour la série complète. Toutes les réponses portent le statut HTTP 200.

| Région de la fonction | Appels | Médiane d’exécution | Cumul |
| --- | ---: | ---: | ---: |
| `eu-central-2` | 489 | 512 ms | 256,42 s |
| `eu-west-3` | 1 | 1 421 ms | 1,42 s |

Les temps d’exécution enregistrés par Supabase (`execution_time_ms`) totalisent
**257,84 s** pour **272,10 s** de mesures cumulées côté application, soit environ 95 %.
Cela inclut notamment le temps que la fonction passe à attendre ses dépendances.
Le test ne permet pas d’isoler les durées propres à Auth, à PostgreSQL et aux trajets réseau.

La base est en `eu-west-1` et la passerelle s’est exécutée dans d’autres régions.
Le [nouvel essai](optimisation-synchronisation.md) mesure séparément l’effet
de l’invocation régionale et celui de la réutilisation du registre vérifié.

## Protocole et limites

- Le [banc hébergé](../src-tauri/src/cloud/devices/tests/sync_flow/hosted.rs) utilise deux profils distincts sur le même PC et la même connexion Internet. Chacun a son propre coffre chiffré, son identité d’appareil et une session Supabase Auth avec mot de passe et TOTP. Les trousseaux de test sont en mémoire.
- Le compte temporaire a été créé via Supabase Auth avec une [adresse de test Resend](https://resend.com/docs/dashboard/emails/send-test-emails). Le deuxième profil a été autorisé par le premier avant le chronométrage. La révision initiale est 1. Les révisions mesurées vont de 2 à 36.
- La passerelle déployée `clave-gateway` en version 3 et la base Supabase hébergée en Europe ont traité les écritures. Chaque lecture distante a attendu la révision exacte sur un [canal WebSocket privé](../src-tauri/src/cloud/realtime/tests/hosted.rs). Aucun signal synthétique ni interrogation périodique du coffre.
- Le [scénario commun](../src-tauri/src/cloud/devices/tests/sync_flow/latency.rs) compare les accès, catégories, étiquettes, couleurs, éléments de corbeille et versions de l’historique sur les deux profils après chaque étape. Ces contrôles sont hors chronomètre.
- L’ajout a aussi été mesuré dans [deux fenêtres Chromium](../tests/sql/syncLatency.mjs) avec l’interface compilée, un pont Tauri simulé et les animations réduites. Les appels Supabase passent par le transport Rust de Clave. Les 34 autres mesures s’arrêtent au coffre destinataire.
- Le banc lance la lecture après réception de l’accusé de publication et du signal. Deux PC autonomes pourraient commencer la lecture avant le retour de cet accusé. Les résultats décrivent un petit coffre, trois accès actifs au maximum, dans un seul sens. Un seul passage ne permet pas de classer les actions par vitesse.
- Le premier essai s’est interrompu après 29 vérifications, au verrouillage automatique des profils après cinq minutes. Une deuxième tentative a échoué avant les mesures, lors de l’autorisation du deuxième appareil. PostgreSQL a signalé une transition périmée ou inconnue.
- Lors du passage complet, les deux profils de test ont été réglés sur dix minutes de verrouillage automatique. Une pause de deux secondes entre la signature et l’envoi des opérations d’association laisse une marge entre les horloges. Elle ne s’applique jamais aux actions chronométrées. Les réglages des utilisateurs et le déploiement Supabase sont inchangés.
- Seul le passage complet alimente le tableau. Les trois comptes jetables ont été supprimés après déconnexion. Les contrôles ont confirmé l’absence des utilisateurs de test, sessions, facteurs, origines, appareils et coffres correspondants. Les journaux techniques des fournisseurs suivent leur rétention habituelle.
