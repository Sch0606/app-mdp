# Clave Cloud 3.6 — Réveiller le moteur depuis un canal privé

## Point de départ

La phase 3.5 fonctionne sans abonnement. La première migration contient déjà le déclencheur `clave_vault_changed`, un appel à `realtime.send` avec un objet vide et la politique de réception `clave_receive_own_changes`. Le serveur conserve ces éléments. Il n’y a encore aucun abonné Clave actif dans le client. Ne pas inscrire la table des coffres dans Postgres Changes.

## Périmètre et authentification

1. Créer un gestionnaire Rust par session Cloud, uniquement après déverrouillage local, activation autorisée et vérification du registre. Utiliser exclusivement l’origine configurée pour le projet. Ne communiquer ni jeton ni identifiant de canal à la WebView.
2. S’abonner en mode privé au sujet `clave:<auth.uid()>` et à l’événement Broadcast `vault_changed`. Vérifier en recette le refus du mode public, des sessions anonymes, des sujets d’autrui et de toute émission par le client. Auditer les autres politiques de realtime.messages et leur combinaison avant activation.
3. Renouveler l’authentification du canal depuis le travailleur Auth. Fermer et invalider le gestionnaire au verrouillage, à la déconnexion, au changement de compte, à la perte d’assurance ou à la révocation. Fermer aussi en cas de désactivation du mode de recette. Chaque réponse porte le numéro de session locale qui l’a déclenchée.
4. Le sujet actuel est commun au propriétaire. Un appareil ayant encore une session Auth peut apprendre le moment des écritures après retrait du registre. Évaluer cette fuite de métadonnées et la réautorisation des connexions existantes avant de livrer. Une notification ne donne jamais droit aux enveloppes.

## Révision et dédoublonnage

Dans une future migration revue séparément, permettre au déclencheur d’émettre uniquement `{"revision":"42"}`, sous forme de chaîne décimale canonique correspondant au bigint validé. Conserver la compatibilité avec `{}` comme simple signal de réveil. Aucun contenu, empreinte, appareil, clé ou donnée personnelle. Tester la livraison après validation et l’absence de notification après annulation, y compris si la contrainte différée refuse la rotation.

- Le client conserve la dernière révision confirmée dans la file native. Ignorer les numéros déjà confirmés et regrouper les autres en mémoire durant une courte fenêtre. Ne jamais avancer le témoin durable à partir de la notification.
- Au premier abonnement effectif, demander une réconciliation. Pour toute notification utile, passer par la même file sérialisée que « Synchroniser maintenant ». Un seul travail en cours et au plus un réveil différé. Réévaluer le signal à la fin du travail, notamment pour l’écho d’une publication locale.
- Un saut de plusieurs révisions exige une seule lecture du dernier état complet. L’intégrité, l’autorisation, la monotonie et la fusion sont contrôlées par le moteur 3.5. Un numéro annoncé trop élevé ne peut ni empoisonner le témoin ni créer une boucle de tentatives. Rejeter les messages inconnus ou hors limites.
- En cas de coupure, préserver le coffre et la file. Reconnexion avec temporisation exponentielle plafonnée et aléatoire, suspendue hors ligne. Relire après chaque réabonnement pour couvrir les signaux perdus entre la coupure et la reconnexion. Laisser disponibles les reprises manuelles et au déverrouillage. Aucun sondage permanent.

## Critères de validation

Deux sessions synthétiques autorisées, une session étrangère et un appareil retiré. Vérifier la déconnexion pendant une rafale, le renouvellement Auth, la sortie de veille, une publication simultanée, un accusé perdu, un écho avant réponse HTTP, les doublons, les messages permutés ou forgés et la révocation en cours d’abonnement. Mesurer les connexions, les réveils réellement utiles et les lectures par révision sans journaliser les messages ni les sujets. Vérifier qu’une panne du canal n’empêche aucune opération locale et que les quotas de l’offre actuelle suffisent.

## Sauvegardes

Chantier indépendant, non déployé. L’objectif reste sept sauvegardes logiques quotidiennes par coffre, y compris les jours sans changement, en UTC. Vérifier SHA-256 et la nouvelle sauvegarde avant de retirer la plus ancienne. Aucun bucket créé, aucun abonnement payant. Le déclencheur d’une modification ne peut pas assurer ce calendrier.
