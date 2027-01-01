# Clave

Gestionnaire de mots de passe de bureau (Tauri + React).

La version publiée est la 0.4.6. [Le portail](https://portail.clave.fr/) permet déjà de se connecter
ou de créer un compte Cloud depuis un navigateur. Les instructions ci-dessous sur la gestion
des ordinateurs et les sauvegardes Cloud concernent la [0.4.7 en préparation](docs/releases/0.4.7.md).
Les migrations et la passerelle v5 sont en place. Consultez la [procédure de vérification](docs/preparation-0.4.7.md)
et mettez tous les ordinateurs à jour avant le premier changement de rôle. Le portail
s’ouvre depuis **Mon profil › Compte › Gérer mon compte** sur un ordinateur déverrouillé.

## Mise à jour vers Clave 0.4.6

Depuis la version 0.4.1, ouvrez **Paramètres › À propos** et choisissez
**Rechercher une mise à jour**. Depuis la 0.4.2, Clave vous prévient automatiquement.
Au premier déverrouillage, retrouvez les nouveautés de chaque version manquée.
Si vous passez de la 0.4.4 à la 0.4.6, vous verrez celles de la [0.4.6](docs/releases/0.4.6.md)
et de la [0.4.5](docs/releases/0.4.5.md). Dans **Paramètres › À propos**, seules
les nouveautés de la version installée restent consultables, même hors ligne.

Avant le premier déverrouillage avec cette version, conservez une sauvegarde chiffrée
vérifiée et gardez le kit de secours à part. La sauvegarde des accès exclut l’historique
et la corbeille.

Fermez les anciennes instances de Clave. Au premier déverrouillage, l’application
convertit les coffres v4 et v5 au format v6 après avoir vérifié une copie locale
des fichiers chiffrés d’origine. Les versions antérieures ne lisent pas le format v6.
Les modifications effectuées après la migration ne figurent pas dans les copies d’origine.

## Gérer son compte Clave

Le coffre reste utilisable hors ligne, sans compte. En haut à gauche du coffre ouvert,
**Mon profil** ouvre un panneau centré sans fermer la fiche en cours. Dans la barre latérale
du panneau, **Profil** permet de choisir une photo. Une fois connecté, vous retrouvez la même
miniature dans Clave et sur le portail de vos autres ordinateurs. En mode local, la photo reste
sur cet appareil. **Compte** affiche votre adresse e-mail et l’état de la synchronisation du coffre.

Après une connexion directe à [portail.clave.fr](https://portail.clave.fr/), vous retrouvez
la vue d’ensemble de **Mon compte** dans ce navigateur pendant 30 jours après votre dernière
visite. Sur un ordinateur partagé, utilisez **Se déconnecter** avant de partir.
Cette session ne connecte pas l’application et ne donne pas accès au coffre.
Pour connecter l’application, déverrouillez le coffre et cliquez sur **Mon profil › Compte › Se connecter dans le navigateur**.
Lors de la création du coffre, le bouton **Compte Cloud** donne aussi accès au [portail Clave](docs/portail-clave.md)
dans votre navigateur. Utilisez un mot de passe Cloud distinct du mot de passe maître.
Saisissez le mot de passe maître uniquement dans l’application.

Après connexion, Clave conserve automatiquement la session sur cet ordinateur si le
trousseau système est disponible. Le coffre reste verrouillé au démarrage.
Pour retirer le compte, déverrouillez le coffre,
cliquez sur **Mon profil › Compte › Gérer mon compte** puis sur **Se déconnecter sur cet appareil**
dans le navigateur.

### Retrouver son coffre sur un deuxième ordinateur

1. Sur un ordinateur administrateur, déverrouillez le coffre avec le mot de passe maître,
   connectez-vous au Cloud et terminez une synchronisation. Clave prépare une invitation
   à usage unique. Vous pouvez ensuite éteindre cet ordinateur.
2. Sur le nouvel ordinateur, créez ou déverrouillez le coffre local. Connectez-vous au même
   compte depuis **Mon profil › Compte**. Gardez votre kit de secours à part.
3. Dans **Paramètres › Synchronisation**, choisissez **Synchroniser ce coffre**.
   Sur ce nouvel ordinateur, saisissez le code de l’application d’authentification ou, en son
   absence, le code reçu par e-mail. Saisissez ensuite le mot de passe maître du coffre
   synchronisé uniquement dans Clave. Les deux coffres sont réunis et les catégories
   homonymes reçoivent un numéro pour les distinguer.

Les modifications sont chiffrées sur l’appareil. La synchronisation démarre au
déverrouillage et reprend après une coupure réseau. L’indicateur **Synchronisation**,
au-dessus de **Paramètres**, affiche son état et l’heure du dernier échange réussi.
Cliquez dessus pour ouvrir **Paramètres › Synchronisation** et mettre la synchronisation
en pause ou la reprendre. Une pause ne révoque pas l’appareil.
Une synchronisation propage aussi les suppressions. Conservez des sauvegardes distinctes.

Les essais automatisés sur deux profils ne remplacent ni un essai sur deux machines
physiques ni une revue cryptographique indépendante du format CLS6.

### Administrer les ordinateurs depuis le site

Ouvrez **Mon profil › Compte › Gérer mon compte** puis **Appareils** dans le navigateur.
Le [portail](docs/portail-clave.md) indique le rôle et la dernière synchronisation connue.
Mettez tous les ordinateurs à jour avant le premier changement de rôle. Les anciennes versions
ne reconnaissent pas les nouvelles opérations du registre.

Sur un poste administrateur avec validation en deux étapes, nommez un deuxième administrateur
déjà synchronisé. Sur ce dernier, synchronisez puis rouvrez le coffre avec le mot de passe
maître. Vérifiez que vous pouvez administrer les appareils depuis ce poste.
Retirer le rôle conserve la synchronisation. **Révoquer l’accès** renouvelle la clé Cloud
et empêche les échanges futurs. La copie locale de l’ordinateur retiré subsiste.

### Récupérer ses données

Dans **Paramètres › Sauvegarde**, créez régulièrement une sauvegarde chiffrée indépendante.
Testez son importation dans un profil de test. L’import ajoute les accès sans supprimer ceux
du coffre actuel. Pour un accès supprimé, vérifiez d’abord la corbeille.

Dans cette même page, un administrateur peut consulter les sept dernières copies quotidiennes
du serveur accessibles avec la clé actuelle. La restauration rétablit les mots de passe, notes
et codes de validation des accès compatibles encore présents. Elle respecte les suppressions.
La révocation d’un ordinateur rend les copies de la clé précédente inaccessibles. La suppression
du compte efface aussi les copies Cloud.

## Compatibilité des sauvegardes et de l’extension

Le déverrouillage par mot de passe convertit automatiquement l’ancienne protection de la
clé du coffre vers Argon2id. Les anciens mots de passe restent valides. Choisissez au moins
15 caractères pour tout nouveau mot de passe maître ou de sauvegarde. Évitez les suites et les répétitions.
Les versions précédentes de Clave ne peuvent pas ouvrir le nouveau fichier d’authentification
ni importer les nouvelles sauvegardes. Clave conserve la lecture des sauvegardes v1 et v2.

Mettez aussi à jour [l’extension 0.6.4](browser-extension/README.md) et rechargez-la dans
Chrome ou Edge. L’application et l’extension utilisent désormais le protocole chiffré v2.
Le [rapport de sécurité du 12 décembre 2026](docs/audit-securite-2026-12-12.md) décrit les
vérifications réalisées à cette date.

## Partager un accès par lien

Clic droit sur un accès → **Partager par lien** → **Créer le lien**. L’accès est chiffré sur
votre appareil ; la clé reste après le `#` du lien et n’est jamais envoyée au serveur. Le lien
ne s’ouvre qu’une seule fois et expire au plus tard au bout de 7 jours.

Deux façons d’héberger ces liens :

| | Serveur officiel (par défaut) | Votre propre serveur |
| --- | --- | --- |
| Configuration | Aucune : le partage marche tout de suite | Paramètres › Partage › Options avancées › **Utiliser mon propre serveur** |
| Hébergement | Cloudflare Workers + D1, géré par le projet | VPS, Raspberry Pi, NAS… (Docker ou Node) |
| Code | [`cloudflare-worker/`](cloudflare-worker/README.md) | [`share-server/`](share-server/README.md) |
| Taille max. d’un secret | ~10 Ko | ~48 Ko |

Les deux exposent exactement la même API et le même format de lien ; le serveur ne voit dans
les deux cas qu’un texte chiffré opaque. Héberger le vôtre vous évite de dépendre du service
officiel et de ses limites (10 liens par minute et par adresse IP, quotas de l’offre gratuite
Cloudflare). Vous pouvez aussi déployer votre propre instance du Worker : voir
[`cloudflare-worker/README.md`](cloudflare-worker/README.md).

## Créer un vrai compte Clave Cloud

Lancez `pnpm demo:connexion` à la racine du projet. La commande utilise la fenêtre de
`pnpm dev` ou démarre Clave si nécessaire, puis ouvre **Créer un compte** dans le navigateur.
Gardez Clave ouvert pendant l’essai. La [configuration Cloud](docs/configuration-supabase.md)
de développement est nécessaire.

1. Utilisez une adresse disponible dont vous pouvez consulter les messages.
2. Choisissez un mot de passe Cloud distinct du mot de passe maître. Pour créer une fiche dans votre coffre, cochez **Enregistrer cet accès dans Clave** avant de cliquer sur **Créer le compte**.
3. Saisissez ou collez le code reçu par e-mail. Clave le vérifie automatiquement dès le sixième chiffre.
4. Choisissez **Configurer maintenant** pour associer une application d’authentification ou **Plus tard** pour continuer sans l’activer.

Le compte reste utilisable dans Clave. Pour tester une reconnexion, choisissez
**Se déconnecter** puis **Connexion**. Le bouton **Terminer l’essai** ferme la session
du portail, qui expire au bout de 15 minutes. Relancez la commande pour obtenir un nouveau lien.
La session Cloud de l’application reste indépendante. Si vous avez demandé l’enregistrement
et que le coffre est fermé, ouvrez-le dans Clave dans les dix minutes qui suivent la confirmation.

## Tester le bouton Synchronisation sans compte

Lancez `pnpm demo:sync-bouton` à la racine du projet. Le navigateur ouvre un coffre
fictif déjà associé. Cliquez sur **Synchronisation** au-dessus de **Paramètres**
pour accéder aux réglages. Changez un favori pour voir « En cours… » puis « À jour ».
Ce délai est simulé. La démo ne contacte pas Clave Cloud. Arrêtez-la avec `Ctrl+C`.

Consultez les mesures des 35 actions [sur Supabase avant et après optimisation](docs/optimisation-synchronisation.md)
et [entre deux coffres en local](docs/latence-synchronisation.md).

## Tester la première synchronisation

Lancez `pnpm demo:sync` à la racine du projet. Le navigateur ouvre un coffre fictif.
Après la rotation de l’icône, saisissez `000042` puis choisissez **Autoriser**.
Un autre code permet de tester le refus. Actualisez la page pour recommencer ou
arrêtez la démo avec `Ctrl+C`. La démo ne contacte pas Clave Cloud.

## Prévisualiser les notifications de mise à jour

| Commande | Aperçu |
| --- | --- |
| `pnpm demo:maj` | Mise à jour disponible |
| `pnpm demo:nouveautes` | Nouveautés de la version installée |

Si `pnpm dev` tourne, lancez la commande dans un second terminal à la racine du projet.
La notification apparaît dans le coffre déverrouillé. Sinon, la commande ouvre le
coffre de démonstration dans le navigateur. Arrêtez la démo avec `Ctrl+C`.

Dans l’aperçu, « Installer puis redémarrer » simule l’installation et affiche les
nouveautés. Aucun téléchargement ni redémarrage réel n’est lancé.
