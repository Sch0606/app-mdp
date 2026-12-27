# Clave Cloud 3.5 — Utiliser et diagnostiquer le moteur Rust

## Activation de recette

Les éditions ordinaires gardent la synchronisation désactivée. Même en développement, il faut la variable de processus `CLAVE_SYNC_TEST=synthetique`, un compte déjà autorisé, un coffre local neuf et vide et l’action explicite « Activer sur ce coffre de test vide ». Le premier chargement ne peut donc pas publier un coffre personnel déjà rempli. Après activation, **toute donnée ajoutée à ce profil sera synchronisée**, y compris les futures restaurations. Utiliser uniquement des profils et comptes de recette isolés après autorisation. Ne jamais positionner cette variable de manière permanente. La retirer puis quitter complètement Clave suspend les publications au redémarrage sans effacer la file.

Les opérations du registre sont indépendantes de cette activation. Créer une demande ou l’accepter modifie le compte, même si les écritures de contenu sont désactivées. Une simple connexion ne suffit jamais à ouvrir le coffre distant. La recette de référence sans compte est [le banc local](phase-3-5-tests-synchronisation.md).

## Intégration

La commande Tauri `gerer_ordinateurs_cloud` est réservée à la fenêtre principale et vérifie le déverrouillage local. Elle transmet une action typée, le numéro de session locale et un handle natif à la file Auth existante. Le traitement bloquant reste sur son travailleur. Aucun compte, URL, jeton, chemin de fichier, document ou secret n’est accepté depuis React. Les seuls paramètres des actions de décision sont des identifiants publics de candidats. Le stockage natif fournit les clés au module devices. Le client HTTPS de safe_fetch limite les réponses de la passerelle à 8 Mio.

| Action | Effet |
|---|---|
| actualiser | Relire l’historique signé depuis le témoin natif, vérifier le lot courant et essayer sa propre enveloppe |
| inviter, demander | Remettre la tête et la chaîne publiques sur un support indépendant, puis signer Request en tant que Member |
| verifier, repondre | Générer le défi de possession existant puis l’ouvrir sur le poste candidat et signer la réponse |
| accepter, refuser | Vérifier le défi, la comparaison indépendante et le rôle avant Grant, ou signer Refuse |
| activer, reprendre | Lier un espace de test puis lancer la réconciliation, ou reprendre la file déjà liée |

Le poste initial retrouve le coffre logique via sa proposition d’amorçage. Il ne recrée pas sa racine lorsque le témoin a avancé. Le poste candidat conserve la référence du coffre sous un nom lié à l’identité, au compte et au projet. La vérification publique du journal ne nécessite aucune enveloppe d’époque. Après admission seulement, les lectures signées history et batch permettent de vérifier le lot complet et d’en ouvrir localement son propre élément. Les détails du transport figurent dans [l’architecture](phase-3-5-architecture-synchronisation.md).

## File et reprise

Le fichier v6, déjà remplacé atomiquement après relecture, est la source durable des modifications. Une seule entrée du trousseau par installation enregistre le périmètre, l’espace, l’état de rattachement, la révision confirmée, les empreintes du chiffré distant et du fichier local, l’empreinte de la proposition en cours et l’heure du dernier succès. Une nouvelle modification remplace l’état à envoyer sans perdre sa causalité. Aucun journal d’opérations en clair. Un autre compte ou un autre espace ne peut reprendre cette liaison.

1. Un retour en ligne, une ouverture confirmée ou une publication locale déclenche une reprise, uniquement en mode de recette activé. Les signaux rapprochés sont regroupés pendant 800 ms. Le verrouillage invalide les réponses de la session précédente. La file Auth sérialise les demandes et le travailleur vérifie encore le déverrouillage avant les envois.
2. Chaque passage relit le document, y compris après un arrêt brutal. Une révision antérieure, une disparition après publication, deux contenus distincts pour une même révision, un format inconnu ou un échec d’authentification suspendent la fusion. L’absence autorise uniquement la création initiale par le premier poste. Le membre attend cette publication.
3. Le rattachement du membre à un autre espace exige une réplique vierge et sans historique ni marqueurs. Le nouveau poste crée son auteur local. Les maîtres et clés locales restent indépendants. Une modification locale avant la première réception bloque tout remplacement inter-espace.
4. Sous verrou du profil, Rust relit le fichier courant et applique la fusion existante. Les propriétés indépendantes se combinent, les vraies concurrences suivent le départage v6. Une réplique déjà couverte ne crée aucune écriture Cloud. Un échec de sauvegarde locale interrompt l’envoi.
5. Avant émission, le poste enregistre et relit son intention. Il ne conserve ni défi ni requête prête à rejouer. Après perte d’accusé, la lecture de la révision et de son empreinte, puis la comparaison causale, évitent le double envoi. Un 409 impose une nouvelle lecture. Une écriture locale pendant le vol est détectée par comparaison de l’empreinte du fichier. Trois passages maximum par appel. La reprise automatique est bornée à trois délais progressifs avec une petite variation aléatoire. Aucun sondage permanent.
6. La fiche de réglages affiche le résultat, les modifications en attente et la dernière réussite. En cas d’erreur réseau ou de session, conserver le profil. Ne jamais vider le trousseau pour réparer un conflit. Reconnecter le compte si nécessaire et cliquer sur « Synchroniser maintenant ». Un refus d’accès à l’historique peut traduire une révocation ou une preuve refusée. Le serveur conserve un refus générique.

## Deux ordinateurs physiques

Parcours réservé à une recette autorisée. Ouvrir la même session de compte sur chaque poste par le parcours Auth normal et déverrouiller chaque coffre local. Dans **Paramètres › Sauvegarde › Ordinateurs et synchronisation**, choisir « Actualiser les ordinateurs ».

1. Sur A, créer une invitation. Remettre directement le fichier .clv-device à B sur un support fiable. B ouvre l’invitation. La demande signée devient visible sur A après actualisation.
2. A peut refuser. Pour accepter, choisir « Vérifier la demande », puis remettre le fichier de vérification à B. Sur B, choisir « Répondre à la vérification ». Remettre directement à A le fichier de réponse produit par B.
3. A choisit « Vérifier la réponse et autoriser ». Rust compare l’empreinte fournie directement par B au défi conservé en mémoire et vérifie les signatures, la possession ML-KEM, la session, la tête et le rôle Member. Le lot et Grant sont indivisibles. Actualiser B pour vérifier son autorisation.
4. Le support doit rester sous contrôle des deux personnes ou postes concernés. Les fichiers contiennent des métadonnées publiques, dont des identités d’appareil et des signatures. Aucun secret d’époque. Les retirer du support après usage. Ne pas utiliser un fichier reçu d’un intermédiaire non fiable. En cas de nouvelle tête, de verrouillage, de fermeture de A ou d’expiration de la demande de cinq minutes, actualiser et recommencer la vérification ou la demande.
5. La validation physique reste à faire. La simulation logicielle exerce le protocole et les deux magasins locaux sans tester la remise physique des fichiers, les dialogues système ou l’émission d’un JWT de production.
