# Synchronisation sur Supabase avant et après optimisation

Le 27 décembre 2026, les 35 modifications ont atteint le second coffre en
moins de deux secondes, dont 29 en moins d’une seconde. Le délai médian a
baissé de **88,8 %**. À l’ajout d’un accès, la ligne est apparue dans la
seconde fenêtre **0,862 s** après le clic sur « Enregistrer ».

## Trois passages sur le même projet hébergé

Les temps sont en secondes. Les colonnes de droite comptent les actions
de coffre à coffre. Le clic jusqu’à l’affichage est mesuré en plus pour
l’ajout. Le 95ᵉ percentile correspond à la 34ᵉ valeur sur 35 par ordre croissant.

| Version | Appels par action | Clic à l’affichage | Médiane | 95ᵉ percentile | Maximum | Sous 1 s | Sous 2 s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Version initiale | 14 | 7,721 | 7,692 | 8,916 | 8,943 | 0/35 | 0/35 |
| Région de la base | 14 | 2,231 | 2,074 | 2,377 | 4,312 | 0/35 | 13/35 |
| Région de la base et registre réutilisé | 6 | 0,862 | 0,858 | 1,075 | 1,077 | 29/35 | 35/35 |

Le premier changement a rapproché la fonction de la base de données.
Le second a évité huit requêtes par modification lorsque les deux profils
disposent du registre courant. Les [mesures initiales](latence-supabase.md)
détaillent la première version. Les résultats décrivent ces trois passages.
La charge du service et les conditions du réseau ont pu varier entre les essais.

## Détail des 35 actions

Chaque ligne suit une écriture du premier profil jusqu’à son application durable
sur le second. Les trois premières durées comparent les passages. Les trois
dernières détaillent la version optimisée, toujours en secondes.

- **Envoi** va du début de l’écriture à l’accusé de publication.
- **Signal à** mesure l’arrivée du message Realtime depuis le même départ.
  Cette durée peut être inférieure à l’envoi et ne s’ajoute pas au total.
- **Réception** couvre le temps restant après l’accusé, jusqu’à l’application
  dans le second coffre. Les durées sont arrondies séparément. Le décompte des
  actions sous chaque seuil utilise les valeurs avant arrondi.

| Action | Avant | Région seule | Après | Envoi | Signal à | Réception |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Ajouter un accès | 7,693 | 2,202 | 0,835 | 0,558 | 0,560 | 0,278 |
| Renommer l’accès | 7,507 | 2,076 | 0,958 | 0,599 | 0,604 | 0,359 |
| Modifier l’identifiant | 7,397 | 2,104 | 1,077 | 0,565 | 0,566 | 0,512 |
| Changer le mot de passe | 7,544 | 1,966 | 0,845 | 0,558 | 0,559 | 0,287 |
| Modifier l’adresse du site | 7,371 | 1,893 | 0,880 | 0,501 | 0,499 | 0,379 |
| Modifier l’icône | 7,541 | 1,941 | 0,813 | 0,562 | 0,548 | 0,252 |
| Modifier les notes | 8,916 | 1,873 | 0,809 | 0,520 | 0,525 | 0,289 |
| Ajouter une clé TOTP | 7,844 | 1,902 | 0,803 | 0,529 | 0,517 | 0,274 |
| Retirer la clé TOTP | 7,524 | 2,377 | 0,851 | 0,560 | 0,565 | 0,291 |
| Ajouter aux favoris | 7,984 | 2,130 | 0,856 | 0,525 | 0,527 | 0,331 |
| Retirer des favoris | 7,574 | 2,088 | 0,837 | 0,510 | 0,513 | 0,327 |
| Enregistrer la dernière consultation | 7,740 | 1,901 | 0,959 | 0,549 | 0,552 | 0,409 |
| Créer une étiquette | 8,364 | 2,203 | 1,069 | 0,606 | 0,598 | 0,463 |
| Changer sa couleur | 8,023 | 2,074 | 0,926 | 0,587 | 0,588 | 0,339 |
| Associer une étiquette à un accès | 7,755 | 2,259 | 0,819 | 0,545 | 0,547 | 0,275 |
| Retirer l’étiquette de l’accès | 7,867 | 2,000 | 0,836 | 0,545 | 0,544 | 0,290 |
| Associer deux étiquettes | 7,759 | 1,959 | 0,979 | 0,577 | 0,579 | 0,401 |
| Renommer une étiquette | 7,669 | 2,153 | 0,858 | 0,564 | 0,567 | 0,294 |
| Fusionner deux étiquettes | 7,661 | 1,947 | 0,952 | 0,663 | 0,649 | 0,289 |
| Supprimer une étiquette utilisée | 7,796 | 2,128 | 1,007 | 0,714 | 0,715 | 0,293 |
| Restaurer une version de l’historique | 7,615 | 2,039 | 0,837 | 0,546 | 0,545 | 0,290 |
| Mettre un accès à la corbeille | 7,540 | 2,099 | 0,875 | 0,582 | 0,558 | 0,293 |
| Restaurer l’accès | 7,841 | 4,312 | 0,857 | 0,587 | 0,592 | 0,270 |
| Supprimer à nouveau l’accès restauré | 7,819 | 2,246 | 1,075 | 0,681 | 0,679 | 0,394 |
| Supprimer définitivement l’accès | 8,943 | 2,086 | 0,903 | 0,603 | 0,604 | 0,300 |
| Créer une catégorie vide | 8,123 | 2,217 | 1,016 | 0,694 | 0,701 | 0,322 |
| Importer deux accès ensemble | 7,588 | 1,947 | 0,853 | 0,563 | 0,550 | 0,291 |
| Fusionner les deux doublons | 7,603 | 2,070 | 0,833 | 0,559 | 0,564 | 0,273 |
| Renommer la catégorie | 7,571 | 1,919 | 0,806 | 0,533 | 0,530 | 0,273 |
| Mettre la catégorie et son contenu à la corbeille | 7,726 | 2,005 | 0,844 | 0,568 | 0,570 | 0,276 |
| Restaurer la catégorie et son contenu | 7,692 | 1,981 | 0,918 | 0,593 | 0,594 | 0,325 |
| Supprimer à nouveau la catégorie restaurée | 7,729 | 2,129 | 1,003 | 0,553 | 0,555 | 0,450 |
| Supprimer définitivement la catégorie | 7,530 | 2,103 | 0,797 | 0,533 | 0,535 | 0,264 |
| Vider la corbeille | 7,607 | 1,878 | 0,869 | 0,560 | 0,537 | 0,309 |
| Restaurer la sauvegarde déjà vérifiée | 7,648 | 2,003 | 0,890 | 0,577 | 0,572 | 0,312 |

## Trajet réseau et contrôles

- Le [transport Rust](../src-tauri/src/cloud/transport.rs) demande
  [l’exécution régionale de Supabase](https://supabase.com/docs/guides/functions/regional-invocation)
  en Irlande (`eu-west-1`), région de la base, pour la passerelle du coffre.
  Après une erreur d’envoi ou une réponse 5xx, les requêtes suivantes reprennent
  le routage automatique pendant une minute. Une écriture incertaine exige une relecture.
- La [synchronisation automatique](../src-tauri/src/cloud/devices/sync.rs) garde
  en mémoire le registre public signé et les enveloppes chiffrées. Chaque échange
  revérifie les signatures, les destinataires, l’identité et la dernière empreinte
  conservée dans le trousseau. La clé déchiffrée n’est jamais mise en cache.
- Les deux postes effectuent chacun une lecture signée et l’émetteur publie
  la nouvelle révision. Chaque opération obtient son propre défi. La
  [passerelle](../supabase/functions/clave-gateway/protocol.js) contrôle la session,
  l’appareil et la tête du registre. La transaction contrôle l’époque du coffre.
  Après un refus de lecture, Clave redemande le registre complet. Un appareil
  révoqué ne peut pas poursuivre avec son ancienne copie.
- Le [contrôleur](../src-tauri/src/cloud/realtime.rs) efface la copie au
  verrouillage, à la déconnexion, au changement de jeton ou à la suspension.
  Le démarrage, les changements d’appareils et la reprise après incident
  peuvent demander des échanges supplémentaires.

Les journaux de la passerelle confirment 490 appels pour la série avec la
région seule, puis 210 pour la série optimisée, tous en `eu-west-1` avec
une réponse HTTP 200. La durée médiane d’exécution d’un appel passe de
115 à 109 ms. Ces mesures excluent la création du compte et l’association.
Aucun déploiement de fonction ni changement de schéma n’a été nécessaire.

## Périmètre du test

- Le [banc Rust](../src-tauri/src/cloud/devices/tests/sync_flow/hosted.rs)
  utilise deux profils sur un même ordinateur Windows avec une seule connexion Internet,
  deux identités d’appareils, deux coffres chiffrés et deux sessions avec mot de passe
  et TOTP. Les trousseaux de test sont en mémoire. La passerelle, PostgreSQL,
  Supabase Auth et le [canal privé Realtime](../src-tauri/src/cloud/realtime/tests/hosted.rs)
  sont les services hébergés.
- Les deux coffres sont déjà associés et déverrouillés. Chaque série comporte
  un passage par action, dans un seul sens, avec trois accès actifs au maximum.
  Le destinataire attend l’accusé et le signal de révision exact avant la lecture.
  Le [scénario commun](../src-tauri/src/cloud/devices/tests/sync_flow/latency.rs)
  vérifie les révisions 2 à 36 et compare les accès, catégories, étiquettes,
  couleurs, historiques et corbeilles hors chronomètre.
- La mesure du clic utilise [deux fenêtres Chromium](../tests/sql/syncLatency.mjs),
  l’interface compilée et un pont Tauri simulé. Le transport des données est
  celui de Clave. Les 34 autres mesures excluent le rendu de l’interface.
  Ces essais ne garantissent pas le même délai sur deux réseaux distincts
  ou avec un coffre plus volumineux.
- Les deux comptes jetables de cette comparaison ont été déconnectés et
  supprimés. Les contrôles ont confirmé l’absence de compte, session, facteur,
  origine, appareil et coffre résiduels pour chacun. Les journaux techniques
  des fournisseurs suivent leur durée de conservation habituelle.
