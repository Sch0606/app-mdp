# Serveur de partage officiel de Clave (Cloudflare Workers + D1)

C’est le serveur utilisé **par défaut** par Clave pour la fonction **Partager par lien** :
`https://clave-share.clave-share.workers.dev`. Il reproduit exactement l’API de
[`share-server`](../share-server/README.md), si bien que Clave fonctionne indifféremment avec l’un ou l’autre.

## Fonctionnement

1. Clave chiffre l’accès sur l’appareil (AES-256-GCM, clé aléatoire de 256 bits).
2. Seul le texte chiffré est envoyé au Worker, qui le stocke dans D1 et renvoie un identifiant.
3. Le lien a la forme `https://…/s/<id>#<clé>`. La partie après le `#` n’est jamais envoyée
   par les navigateurs : le serveur ne peut pas lire le contenu.
4. Le destinataire ouvre le lien puis clique sur **Révéler**. Le Worker lit et supprime le secret
   **en une seule requête** (`DELETE … RETURNING`) ; le déchiffrement a lieu dans le navigateur.

Garanties :

- Ouvrir la page ne consomme rien. Seul le clic appelle l’API : les aperçus de liens
  (WhatsApp, Discord, Slack…) ne détruisent pas le secret.
- La page retire la clé de la barre d’adresse dès son chargement (`history.replaceState`).
- La durée de vie va de 5 minutes à 7 jours. Un cron horaire supprime les secrets expirés jamais ouverts.
- Le texte chiffré est limité à environ 10 Ko.
- Les identifiants font 128 bits, tirés avec `crypto.getRandomValues`.
- Aucun script externe. La CSP est stricte (script dans `/viewer.js`, rien d’inline), avec
  `Referrer-Policy: no-referrer`, `Cache-Control: no-store` et `X-Content-Type-Options: nosniff`.
- Aucune journalisation du contenu reçu ; l’observabilité Workers est désactivée.
- Limitation par adresse IP : 10 créations et 30 lectures par minute. Une limite atteinte
  (ou un quota de l’offre gratuite dépassé) renvoie un `429`, que Clave affiche comme
  « Service de partage temporairement indisponible, réessayez plus tard ».

Même modèle de menace que `share-server` : le chiffrement protège contre un serveur passif.
Pour un secret sensible, utilisez le déchiffreur hors ligne
[`share-server/offline/dechiffreur-clave.html`](../share-server/offline/dechiffreur-clave.html) :
le Worker autorise ses appels (CORS ouvert sur `/api/*`).

## API

| Méthode | Chemin | Rôle |
| --- | --- | --- |
| `POST` | `/api/secrets` | `{ ciphertext, ttl }` → `201 { id, expiresAt }` (`expiresAt` en millisecondes) |
| `POST` | `/api/secrets/:id/reveal` | `200 { ciphertext }` puis suppression, sinon `404` |
| `GET` | `/s/:id` | Page de consultation (ne consomme rien) |
| `GET` | `/healthz` | `{"ok":true}` |

## Fichiers

- `src/index.js` : le Worker (API, page, cron).
- `src/public/` : page de consultation, embarquée dans le Worker (copie adaptée de `share-server/public`).
- `schema.sql` : table `secrets` de D1.
- `wrangler.toml` : configuration (D1, limitation de débit, cron horaire).

## Déployer votre propre instance

Il vous faut un compte Cloudflare (l’offre gratuite suffit) avec une adresse e-mail vérifiée.

```bash
cd cloudflare-worker
npm install
npx wrangler login
npx wrangler d1 create clave-share        # copiez le database_id dans wrangler.toml
npx wrangler d1 execute clave-share --remote --file=schema.sql
npx wrangler deploy
```

Vérifiez ensuite que `https://clave-share.<votre-sous-domaine>.workers.dev/healthz` affiche `{"ok":true}`,
puis saisissez cette adresse dans Clave : **Paramètres › Partage › Options avancées › Utiliser mon propre serveur**.

## Développement local

```bash
npx wrangler d1 execute clave-share --local --file=schema.sql
npx wrangler dev
```
