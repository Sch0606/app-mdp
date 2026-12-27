# Clave — Revue des autorisations et des vérifications de fuites

20 décembre 2026 · Revue du code, des capacités et des parcours sur coffres fictifs

## Décisions

La revue couvre les commandes enregistrées dans [lib.rs](../src-tauri/src/lib.rs),
les deux fenêtres Tauri, les modules natifs, les appels React, l’extension et les
échanges avec les services de partage et de vérification. La question pour chaque
invite est de savoir ce que l’utilisateur autorise et ce qui resterait possible
si le code de l’interface agissait seul.

### Fenêtres et confirmations

Les versions `v0.3.6` et `v0.3.7` ont été comparées au code actuel. La 0.3.7
a ajouté les dialogues « Autorisation unique » ainsi que les fenêtres centrées
de création de catégorie et de suppression d’un accès. La 0.3.8 a ajouté deux
sélecteurs pour le PDF de remplacement. Ces fenêtres ont été retirées. Les
interactions qui existaient en 0.3.6 sont conservées.

La [politique Rust](../src-tauri/src/authorization.rs) vérifie la fenêtre
principale visible et la session pour chaque appel protégé. Le droit interne
s’applique une seule fois à l’opération et à sa cible pendant 30 secondes au
plus. La fermeture de la fenêtre révoque les droits en cours. Un verrouillage
change la session et les références. Ces vérifications ne prouvent pas la
présence d’un utilisateur. Le risque en session ouverte est détaillé plus bas.

| Action | Comportement |
| --- | --- |
| Protection d’écran, verrouillage de session et mise en veille | Application directe du réglage. Rust compare les états de verrouillage et refuse une écriture concurrente devenue obsolète. |
| Remplissage par extension ou application | Activation et désactivation directes. Les suggestions et la sélection du compte sont conservées. Pour un champ non reconnu, le choix du mot de passe se confirme dans la ligne de suggestion. |
| Accessibilité macOS | Le contrôle de statut reste silencieux. L’invite du système est réservée à l’activation du remplissage de bureau si le droit manque. |
| Remplacer un kit de secours | Les réglages indiquent le dossier utilisé. Après validation du mot de passe maître, Rust écrit un nouveau PDF dans Téléchargements sans écraser de fichier. L’ancien kit reste actif. |
| Activer le kit | Le panneau existant permet d’annuler ou d’activer le kit. Rust relit le PDF au chemin enregistré et vérifie son numéro et sa clé. Si le fichier est absent ou modifié, le kit précédent reste actif. |
| Mot de passe maître et biométrie | Le formulaire exige le mot de passe et la clé du kit à conserver le cas échéant. Le système garde ses propres demandes d’authentification. Les opérations de clés sont sérialisées. |
| Déverrouiller par biométrie | Clave écarte en amont une session ouverte ou périmée, un délai après des échecs, une fenêtre masquée et un enrôlement explicitement désactivé. |
| Consulter un mot de passe, des notes privées ou une clé TOTP | Affichage direct de la valeur demandée. Une perte de focus masque la valeur et invalide toute réponse en attente. Rust refuse une référence périmée ou un champ absent. |
| Code TOTP | Depuis la 0.4.3, l’interface renouvelle les codes des accès visibles par groupes de 64 au plus, sans quota par session. La liste et la fiche partagent le même code. Rust vérifie la fenêtre principale visible et non réduite, lie l’autorisation à la liste ordonnée des cibles et contrôle chaque référence dans une seule lecture du coffre. Seule l’interface connaît les lignes à l’écran. |
| Copier un mot de passe ou un code | Copie directe, même en cas de répétition, de changement de fiche ou de minuterie désactivée. Le module natif conserve le suivi de l’effacement. |
| Appairer ou renouveler le code de liaison | Accès direct depuis les réglages. Le remplacement du code révoque les associations. |
| Partager | Le panneau existant laisse choisir les champs et la durée. Les lecteurs Node et Worker conservent le clic de révélation qui consomme le lien. |
| Sauvegarder et restaurer | L’export utilise le mot de passe fourni dans la page. Pour la restauration, le choix du fichier et le mot de passe restent nécessaires. Le contenu est vérifié avant fusion. |
| Importer depuis un navigateur | Le sélecteur natif remplit le rôle du champ fichier de la 0.3.6. Le choix des entrées reste intégré à la page. Le lot à usage unique reste dans Rust. |
| Extension | Les suggestions et la proposition d’enregistrement ou de remplacement existaient en 0.3.6, y compris si le coffre était verrouillé. |
| Catégories | Le champ de nom de la 0.3.7 s’affiche dans la page. Les panneaux de renommage et de suppression de catégorie sont conservés. |
| Suppression d’un accès | Envoi immédiat à la corbeille depuis la fiche ou le menu. L’appui maintenu reste nécessaire pour la suppression définitive. |

## Inventaire des commandes

Le [registre](../src-tauri/permissions/clave.json) contient 63 commandes, dont
deux pour créer et modifier les étiquettes du coffre.
Le bouton `#generer` utilise le générateur local de React. La commande IPC
`generer` n’avait plus d’appelant. Le générateur interne Rust reste utilisé pour les lots.

| Portée | Commandes nécessaires |
| --- | --- |
| État et session | `auth_status`, `biometrie_status`, `setup_master_password`, `unlock`, `deverrouiller_biometrie`, `lock`, `signaler_activite`, `charger` |
| Gestion des clés | `activer_biometrie`, `desactiver_biometrie`, `changer_mot_de_passe_maitre`, `creer_cle_recuperation`, `confirmer_cle_recuperation`, `annuler_cle_recuperation`, `recuperer_coffre` |
| Secrets et copies | `consulter_mot_de_passe`, `consulter_notes`, `consulter_cle_totp`, `generer_totp`, `generer_codes_totp`, `copier_mot_de_passe`, `copier_totp`, `copier_texte` |
| Édition et classement | `ajouter`, `modifier`, `supprimer_acces`, `fusionner_doublons`, `ajouter_categorie`, `renommer_categorie`, `supprimer_categorie`, `definir_favori`, `creer_etiquette`, `modifier_etiquette`, `marquer_consulte` |
| Versions et corbeille | `charger_historique`, `charger_corbeille`, `restaurer_corbeille`, `vider_corbeille`, `supprimer_corbeille`, `restaurer_historique` |
| Santé et sites | `analyser_coffre`, `verifier_fuites`, `domaines_2fa`, `resoudre_icone_site`, `url_changement_mot_de_passe` |
| Import, export et partage | `previsualiser_import`, `importer_selection`, `annuler_import`, `exporter`, `importer`, `partager_acces` |
| Remplissage | `autofill_status`, `set_autofill_enabled`, `copier_code_liaison`, `rotate_autofill_token`, `set_desktop_autofill_enabled` |
| Protection système | `verrouillage_systeme_status`, `definir_verrouillage_systeme`, `protection_ecran_status`, `definir_protection_ecran` |
| Fenêtre de suggestions uniquement | `suggestion_application`, `remplir_application`, `ignorer_application`, `ouvrir_clave_depuis_application` |

Les neuf premiers groupes sont réservés à la fenêtre principale. Les deux
fenêtres ont besoin de s’abonner et de se désabonner des événements. Seule la
principale lit la version, recherche une mise à jour, la télécharge et l’installe
en une opération, ferme la ressource et relance Clave. Les droits de téléchargement
et d’installation séparés ont été retirés. L’ouverture externe est limitée à
HTTP et HTTPS. Les schémas de courrier et de téléphone ont été retirés.
Aucun accès direct des fenêtres au presse-papiers, au trousseau ou au système
de fichiers via un plugin. Voir les [capacités Tauri](https://v2.tauri.app/security/capabilities/).

L’extension utilise `storage` pour l’association et les étapes de connexion.
Son accès réseau déclaré vise le service local sur `127.0.0.1:32191`. Le script
doit pouvoir détecter les formulaires HTTPS, y compris dans les cadres de même
origine. Le script et le service worker refusent les cadres tiers. Le contrôle
`requestPermission` interroge la session locale, sans solliciter le navigateur.
L’[avertissement d’installation de Chrome](https://developer.chrome.com/docs/extensions/develop/concepts/declare-permissions)
lié aux sites HTTPS reste justifié par cette détection automatique. Le logo
n’ajoute aucune ressource accessible aux sites.

## Vérification des fuites

Dans Santé, toute lecture automatique de `verifier_fuites` utilise le mode
`cache`, y compris au retour dans l’onglet et à l’expiration. Le bouton de
vérification utilise `check` pour les résultats manquants ou expirés.
« Tout revérifier » utilise `refresh`. L’annuaire 2FA et les icônes de sites
ont leurs propres accès réseau, indépendants du contrôle des fuites.

Le [client Rust](../src-tauri/src/breach.rs) groupe les mots de passe identiques.
Il n’envoie que des préfixes de cinq caractères et demande le remplissage
des réponses selon l’[API Pwned Passwords](https://haveibeenpwned.com/API/v3#SearchingPwnedPasswordsByRange).
Une erreur réseau ou une réponse invalide ne vaut jamais absence de fuite.
Les plages déjà traitées peuvent être réutilisées après interruption.
Les opérations réseau s’effectuent sans verrou du coffre. Rust vérifie la
session avant chaque requête et avant la publication du résultat.

Le [fichier de cache](../src-tauri/src/store/breach_cache.rs) contient, sous
chiffrement authentifié, un identifiant HMAC propre au coffre, un nombre
d’occurrences éventuellement nul et un horodatage. L’identifiant utilise une
clé dérivée distincte. Aucune empreinte SHA-1, aucun préfixe et aucun nom de site
ne sont persistés dans ce fichier. Chaque consultation recalcule les références
des fiches actuelles. Un mot de passe changé doit être vérifié à nouveau.
Une rotation rend le cache précédent inutilisable. Le cache reste hors sauvegarde.

La validité de 24 h est un choix de compromis. Une fuite publiée entre deux
contrôles ne sera visible qu’au prochain contrôle réseau. Les résultats périmés,
datés du futur ou sans correspondance sont écartés à la prochaine lecture.
Le fichier chiffré peut subsister au-delà de cette durée sur disque.

## Limites à conserver dans le suivi

- Une interface principale compromise peut demander des secrets, les exporter
  avec un mot de passe de son choix, créer un partage, modifier les réglages et
  simuler une activité pendant une session ouverte. La suppression des dialogues
  retire le contrôle indépendant du consentement pour ces actions. La portée
  des commandes, le verrouillage et les contrôles de session restent appliqués.
- Un logiciel local peut conserver les copies. Le PDF de secours contient la
  clé en clair. Vérifier que le dossier Téléchargements est privé et non
  synchronisé avant de demander le kit. Après activation, conserver une copie
  en lieu sûr et retirer le PDF de ce dossier. Une annulation laisse un PDF
  provisoire sans pouvoir de récupération.
- La fermeture de la fenêtre conserve le processus de remplissage en arrière-plan.
  Le verrouillage du coffre et la fermeture de la fenêtre sont deux actions distinctes.
- Le serveur de partage fournit aussi le code du lecteur. La sécurité du déploiement
  et l’intégrité du code servi restent nécessaires. La revue n’a utilisé aucun
  coffre réel, serveur de production ou identifiant personnel.

## Vérifications du 20 décembre 2026

| Vérification | Résultat |
| --- | --- |
| `pnpm check` | 187 tests Rust réussis. Trois essais natifs sont exclus de la suite standard. |
| Essais natifs sous Windows | WebView2 a vérifié l’isolation des fenêtres, cinq consultations successives, la modification du verrouillage, l’export et la restauration sans simuler d’accord. La détection de Windows Hello a été testée avec une identité fictive. |
| `pnpm test:unit` | 94 tests JavaScript réussis. |
| `pnpm test:e2e --workers=3` | 111 scénarios Playwright réussis. |
| `python -B tests/test_tauri_static_app.py` | Neuf contrôles statiques réussis. |
| `pnpm web:build` | Compilation réussie. Vite signale des fichiers JavaScript de plus de 500 ko. |

Windows a refusé la création de la station privée nécessaire au test natif
du presse-papiers (erreur 5). L’essai s’est arrêté avant tout accès au
presse-papiers personnel. Les tests unitaires d’effacement ont réussi.

Les contrôles de fuites utilisent des réponses simulées. L’authentification
avec un dispositif biométrique réel et l’exécution sous macOS ou Linux
restent à vérifier. Les écrans du coffre et du verrouillage ont été examinés
en mode démo dans les thèmes clair et sombre.
