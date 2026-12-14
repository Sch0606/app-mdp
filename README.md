# Clave

Gestionnaire de mots de passe de bureau (Tauri + React).

## Mise à jour du coffre et de l’extension

Avant le premier déverrouillage avec cette version, conservez une sauvegarde chiffrée
vérifiée et gardez le kit de secours à part. La sauvegarde des accès exclut l’historique
et la corbeille.

Le déverrouillage par mot de passe convertit automatiquement l’ancienne protection de la
clé du coffre vers Argon2id. Les anciens mots de passe restent valides. Choisissez au moins
8 caractères pour tout nouveau mot de passe maître ou de sauvegarde.
Les versions précédentes de Clave ne peuvent pas ouvrir le nouveau fichier d’authentification
ni importer les nouvelles sauvegardes. Clave conserve la lecture des sauvegardes v1 et v2.

Mettez aussi à jour [l’extension 0.6.1](browser-extension/README.md) et rechargez-la dans
Chrome ou Edge. L’application et l’extension utilisent désormais le protocole chiffré v2.
Le [rapport de sécurité du 12 décembre 2026](docs/audit-securite-2026-12-12.md) décrit les
vérifications, la migration et les limites de cette version.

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
