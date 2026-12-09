// Serveur de partage officiel de Clave, sur Cloudflare Workers + D1.
//
// Reproduit exactement l'API de share-server/server.js :
//   POST /api/secrets              { ciphertext, ttl }  → 201 { id, expiresAt }
//   POST /api/secrets/:id/reveal                        → 200 { ciphertext } puis suppression, sinon 404
//   GET  /s/:id                    page de consultation (ne consomme rien)
//   GET  /healthz                  { ok: true }
//
// Le Worker ne voit jamais la clé : elle reste dans le fragment (#…) du lien, que les
// navigateurs n'envoient pas. Il ne stocke qu'un texte chiffré opaque, détruit à la
// première lecture. Rien de ce qui est reçu n'est journalisé.

import viewerHtml from './public/viewer.html'
import viewerCss from './public/viewer.css'
import viewerJs from './public/viewer.js'

const MIN_TTL_SECONDS = 5 * 60
const MAX_TTL_SECONDS = 7 * 24 * 60 * 60
// Environ 10 Ko de données chiffrées une fois décodées (base64url : 4 caractères pour 3 octets).
const MAX_CIPHERTEXT_LENGTH = 14 * 1024
const MAX_BODY_BYTES = 16 * 1024
const ID_PATTERN = /^[A-Za-z0-9_-]{22}$/
const CIPHERTEXT_PATTERN = /^[A-Za-z0-9_-]+$/

const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
}

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
}

const STATIC_FILES = {
  '/viewer.js': [viewerJs, 'text/javascript; charset=utf-8'],
  '/viewer.css': [viewerCss, 'text/css; charset=utf-8'],
}

class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function respond(status, body, headers = {}) {
  const isJson = typeof body !== 'string'
  return new Response(isJson ? JSON.stringify(body) : body, {
    status,
    headers: {
      ...SECURITY_HEADERS,
      'Content-Type': isJson ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
      ...headers,
    },
  })
}

/** Identifiant de 128 bits en base64url (22 caractères), comme share-server. */
function randomId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function validateCreation(body) {
  if (!body || typeof body !== 'object') return 'Requête invalide.'
  const { ciphertext, ttl } = body
  if (typeof ciphertext !== 'string' || !ciphertext || !CIPHERTEXT_PATTERN.test(ciphertext)) return 'Texte chiffré invalide.'
  if (ciphertext.length > MAX_CIPHERTEXT_LENGTH) return 'Secret trop volumineux.'
  if (!Number.isInteger(ttl) || ttl < MIN_TTL_SECONDS || ttl > MAX_TTL_SECONDS) return 'Durée de validité invalide.'
  return ''
}

async function readJson(request) {
  const declared = Number(request.headers.get('content-length') || 0)
  if (declared > MAX_BODY_BYTES) throw new HttpError(413, 'Requête trop volumineuse.')
  const text = await request.text()
  if (text.length > MAX_BODY_BYTES) throw new HttpError(413, 'Requête trop volumineuse.')
  try {
    return JSON.parse(text || 'null')
  } catch (_) {
    throw new HttpError(400, 'JSON invalide.')
  }
}

/** Limitation par adresse IP via le binding Rate Limiting, s'il est configuré. */
async function allowed(limiter, request) {
  if (!limiter) return true
  const key = request.headers.get('cf-connecting-ip') || 'unknown'
  try {
    const { success } = await limiter.limit({ key })
    return success
  } catch (_) {
    return true
  }
}

/** Les quotas de l'offre gratuite (D1, Workers) se traduisent en 429 côté client. */
function isQuotaError(error) {
  return /limit|quota|exceeded|too many/i.test(String(error?.message || ''))
}

async function createSecret(request, env) {
  if (!(await allowed(env.CREATE_LIMITER, request))) {
    return respond(429, { error: 'Trop de partages. Réessayez plus tard.' }, CORS_HEADERS)
  }
  if (!/^application\/json\b/i.test(request.headers.get('content-type') || '')) {
    return respond(415, { error: 'JSON attendu.' }, CORS_HEADERS)
  }
  const body = await readJson(request)
  const problem = validateCreation(body)
  if (problem) return respond(400, { error: problem }, CORS_HEADERS)

  const id = randomId()
  const expiresAt = Date.now() + body.ttl * 1000
  await env.DB.prepare('INSERT INTO secrets (id, ciphertext, expires_at) VALUES (?1, ?2, ?3)')
    .bind(id, body.ciphertext, expiresAt)
    .run()
  return respond(201, { id, expiresAt }, CORS_HEADERS)
}

async function revealSecret(request, env, id) {
  if (!(await allowed(env.REVEAL_LIMITER, request))) {
    return respond(429, { error: 'Trop de tentatives. Réessayez plus tard.' }, CORS_HEADERS)
  }
  let row = null
  if (ID_PATTERN.test(id)) {
    // Lecture unique atomique : la ligne est lue et supprimée par une seule requête.
    row = await env.DB.prepare('DELETE FROM secrets WHERE id = ?1 RETURNING ciphertext, expires_at')
      .bind(id)
      .first()
  }
  if (!row || row.expires_at <= Date.now()) {
    return respond(404, { error: 'Ce lien a déjà été consulté ou a expiré.' }, CORS_HEADERS)
  }
  return respond(200, { ciphertext: row.ciphertext }, CORS_HEADERS)
}

async function route(request, env) {
  const { pathname } = new URL(request.url)

  if (request.method === 'OPTIONS' && pathname.startsWith('/api/')) {
    return new Response(null, { status: 204, headers: { ...SECURITY_HEADERS, ...CORS_HEADERS } })
  }

  if (request.method === 'POST' && pathname === '/api/secrets') return createSecret(request, env)

  const reveal = pathname.match(/^\/api\/secrets\/([^/]+)\/reveal$/)
  if (request.method === 'POST' && reveal) return revealSecret(request, env, reveal[1])

  if (request.method === 'GET' || request.method === 'HEAD') {
    // La page ne consomme rien : un aperçu de lien (messagerie, antivirus) ne détruit pas le secret.
    if (/^\/s\/[A-Za-z0-9_-]{22}$/.test(pathname)) {
      return respond(200, viewerHtml, { 'Content-Type': 'text/html; charset=utf-8', 'X-Robots-Tag': 'noindex, nofollow' })
    }
    if (STATIC_FILES[pathname]) {
      const [content, type] = STATIC_FILES[pathname]
      return respond(200, content, { 'Content-Type': type })
    }
    if (pathname === '/healthz') return respond(200, { ok: true })
  }

  const cors = pathname.startsWith('/api/') ? CORS_HEADERS : {}
  return respond(404, { error: 'Introuvable.' }, cors)
}

export default {
  async fetch(request, env) {
    try {
      return await route(request, env)
    } catch (error) {
      const cors = new URL(request.url).pathname.startsWith('/api/') ? CORS_HEADERS : {}
      if (error instanceof HttpError) return respond(error.status, { error: error.message }, cors)
      if (isQuotaError(error)) return respond(429, { error: 'Service de partage temporairement indisponible, réessayez plus tard.' }, cors)
      return respond(500, { error: 'Erreur interne.' }, cors)
    }
  },

  // Toutes les heures : supprime les secrets expirés jamais consultés.
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(env.DB.prepare('DELETE FROM secrets WHERE expires_at <= ?1').bind(Date.now()).run())
  },
}
