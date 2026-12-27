# Clave

Gestionnaire de mots de passe de bureau (Tauri + React).

## Mise à jour vers Clave 0.4.3

Depuis la version 0.4.1, ouvrez **Paramètres › À propos** et choisissez
**Rechercher une mise à jour**. Depuis la 0.4.2, Clave vous prévient automatiquement.
Au premier déverrouillage, retrouvez les nouveautés de chaque version manquée.
Si vous passez de la 0.4.1 à la 0.4.3, vous verrez celles de la [0.4.3](docs/releases/0.4.3.md)
et de la [0.4.2](docs/releases/0.4.2.md). La prochaine mise à jour affichera seulement
les changements intervenus depuis la 0.4.3. Dans **Paramètres › À propos**, seules
les nouveautés de la version installée restent consultables, même hors ligne.

Avant le premier déverrouillage avec cette version, conservez une sauvegarde chiffrée
vérifiée et gardez le kit de secours à part. La sauvegarde des accès exclut l’historique
et la corbeille.

Fermez les anciennes instances de Clave. Au premier déverrouillage, l’application
convertit les coffres v4 et v5 au format v6 après avoir vérifié une copie locale
des fichiers chiffrés d’origine. Les versions antérieures ne lisent pas le format v6.
Les modifications effectuées après la migration ne figurent pas dans les copies d’origine.

Le coffre reste utilisable hors ligne, sans compte. Clave Cloud utilise un mot de passe
distinct du mot de passe maître. Après connexion, Clave conserve automatiquement la
session sur cet ordinateur si le trousseau système est disponible. Le coffre reste
verrouillé au démarrage. Pour retirer le compte, ouvrez **Compte Cloud** sur l’écran
de verrouillage et choisissez **Se déconnecter sur cet appareil**.

### Retrouver son coffre sur un deuxième ordinateur

1. Sur l’ordinateur qui détient les accès, ouvrez **Compte Cloud** depuis l’écran
   de verrouillage. Utilisez le compte créé sur cet ordinateur. Ajoutez une application
   d’authentification dans **Sécurité du compte** si nécessaire. Déverrouillez le
   coffre et gardez Clave ouvert.
2. Sur le deuxième ordinateur, connectez-vous au même compte. Déverrouillez le
   coffre local ou créez-le et conservez son kit de secours. Si les deux coffres
   contiennent des accès, l’association les réunira sur les deux ordinateurs.
   Les catégories homonymes resteront distinctes, avec un numéro ajouté à leur nom.
3. Sur le premier ordinateur, vérifiez la demande et saisissez le code à six chiffres
   de votre application d’authentification dans les cinq minutes. En cas de doute,
   annulez la demande.

Les modifications sont chiffrées sur l’appareil. La synchronisation démarre au
déverrouillage et reprend après une coupure réseau. L’indicateur **Synchronisation**,
au-dessus de **Paramètres**, affiche son état et l’heure du dernier échange réussi.
Cliquez dessus pour ouvrir **Paramètres › Sauvegarde** et mettre la synchronisation
en pause ou la reprendre. Une pause ne révoque pas l’appareil.
Une synchronisation propage aussi les suppressions. Conservez des sauvegardes distinctes.

Les essais automatisés sur deux profils ne remplacent ni un essai sur deux machines
physiques ni une revue cryptographique indépendante du format CLS6.

## Compatibilité des sauvegardes et de l’extension

Le déverrouillage par mot de passe convertit automatiquement l’ancienne protection de la
clé du coffre vers Argon2id. Les anciens mots de passe restent valides. Choisissez au moins
8 caractères pour tout nouveau mot de passe maître ou de sauvegarde.
Les versions précédentes de Clave ne peuvent pas ouvrir le nouveau fichier d’authentification
ni importer les nouvelles sauvegardes. Clave conserve la lecture des sauvegardes v1 et v2.

Mettez aussi à jour [l’extension 0.6.1](browser-extension/README.md) et rechargez-la dans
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
