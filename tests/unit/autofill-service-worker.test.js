import test from 'node:test'
import assert from 'node:assert/strict'

const session = {}
let listener
let apiAction = 'save'

globalThis.chrome = {
  storage: {
    local: {
      async get() { return { pairingToken: 'paired-token' } },
    },
    session: {
      async setAccessLevel() {},
      async set(values) { Object.assign(session, values) },
      async get(key) { return { [key]: session[key] } },
      async remove(key) { delete session[key] },
    },
  },
  runtime: {
    onMessage: {
      addListener(callback) { listener = callback },
    },
  },
}

let apiFailure = null
const apiCalls = []
const TOKEN = 'paired-token'

async function hmac(message, secret = TOKEN) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const bytes = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message)))
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

// Imite le serveur de Clave : défi signé puis vérification de chaque requête.
function fakeClave(handler, { secret = TOKEN } = {}) {
  const issued = new Set()
  let counter = 0
  return async (url, init) => {
    if (url.endsWith('/hello')) {
      const { clientNonce } = JSON.parse(init.body)
      const serverNonce = `nonce-${(counter += 1)}`
      issued.add(serverNonce)
      const proof = await hmac(`clave-server-v1|${clientNonce}|${serverNonce}`, secret)
      return { ok: true, async json() { return { serverNonce, proof } } }
    }
    const nonce = init.headers['X-Clave-Nonce']
    const route = new URL(url).pathname
    const expected = await hmac(`clave-client-v1|${nonce}|${route}|${init.body}`, secret)
    assert.equal(issued.delete(nonce), true, 'défi inconnu ou réutilisé')
    assert.equal(init.headers['X-Clave-Auth'], expected)
    assert.equal(JSON.stringify(init.headers).includes(TOKEN), false, 'le jeton ne doit jamais être envoyé')
    return handler(url, init)
  }
}

globalThis.fetch = fakeClave(async (url, init) => {
  apiCalls.push({ url, body: JSON.parse(init.body) })
  if (apiFailure) return { ok: false, async json() { return apiFailure } }
  return {
    ok: true,
    async json() {
      return url.endsWith('/candidate-status')
        ? { action: apiAction, ...(apiAction === 'update' ? { label: 'Epic Games' } : {}) }
        : { action: 'save' }
    },
  }
})

await import('../../browser-extension/service-worker.js')

function send(message, url = message.payload?.origin || 'https://example.com/login') {
  return new Promise((resolve, reject) => {
    const keptOpen = listener(message, { tab: { id: 42 }, url }, resolve)
    if (!keptOpen) reject(new Error('Le canal de réponse a été fermé.'))
  })
}

test('le service worker garde le secret en session mais ne le renvoie jamais à la page', async () => {
  const candidate = {
    origin: 'https://example.com',
    username: 'lea@example.fr',
    password: 'Secret-123!',
    createdAt: Date.now(),
  }

  assert.equal((await send({ type: 'stage-candidate', payload: candidate })).ok, true)
  const pending = await send({ type: 'pending-candidate' })

  assert.deepEqual(pending, {
    ok: true,
    data: {
      pending: true,
      candidate: {
        origin: 'https://example.com',
        username: 'lea@example.fr',
        action: 'save',
      },
    },
  })
  assert.equal(JSON.stringify(pending).includes('Secret-123!'), false)

  assert.equal((await send({ type: 'save-pending-candidate' })).ok, true)
  assert.deepEqual(await send({ type: 'pending-candidate' }), { ok: true, data: { pending: false } })
})

test('un compte déjà identique est supprimé de la file sans afficher de proposition', async () => {
  apiAction = 'saved'
  await send({
    type: 'stage-candidate',
    payload: {
      origin: 'https://example.com',
      username: 'lea@example.fr',
      password: 'Secret-123!',
      createdAt: Date.now(),
    },
  })

  assert.deepEqual(await send({ type: 'pending-candidate' }), { ok: true, data: { pending: false } })
  assert.equal(Object.keys(session).length, 0)
})

test('une connexion en plusieurs écrans réunit l’identifiant puis le mot de passe', async () => {
  apiAction = 'save'
  const createdAt = Date.now()

  assert.equal((await send({
    type: 'stage-username',
    payload: { origin: 'https://www.epicgames.com', username: 'lea@example.fr', createdAt },
  })).ok, true)
  assert.equal((await send({
    type: 'stage-candidate',
    payload: { origin: 'https://www.epicgames.com', username: '', password: 'Secret-123!', createdAt },
  })).ok, true)

  const pending = await send({ type: 'pending-candidate' })
  assert.deepEqual(pending.data.candidate, {
    origin: 'https://www.epicgames.com',
    username: 'lea@example.fr',
    action: 'save',
  })
})

test('les requêtes de remplissage utilisent l’origine de l’expéditeur et refusent HTTP', async () => {
  const calls = []
  const previousFetch = globalThis.fetch
  globalThis.fetch = fakeClave(async (url, init) => {
    calls.push(JSON.parse(init.body))
    return { ok: true, async json() { return [] } }
  })
  try {
    const ok = await new Promise((resolve) => listener(
      { type: 'matches', payload: { origin: 'https://victime.example' } },
      { tab: { id: 7 }, url: 'https://example.com/login' },
      resolve,
    ))
    assert.equal(ok.ok, true)
    assert.equal(calls.at(-1).origin, 'https://example.com')

    const refused = await new Promise((resolve) => listener(
      { type: 'credential', payload: { category: 'Perso', index: 0 } },
      { tab: { id: 7 }, url: 'http://example.com/login' },
      resolve,
    ))
    assert.equal(refused.ok, false)
    assert.equal(refused.error.code, 'insecure_origin')
  } finally {
    globalThis.fetch = previousFetch
  }
})

test('un changement de mot de passe transmet l’ancien à Clave et propose la mise à jour de l’entrée', async () => {
  apiAction = 'update'
  apiCalls.length = 0
  assert.equal((await send({
    type: 'stage-candidate',
    payload: { origin: 'https://example.com', username: '', password: 'Nouveau-2', previousPassword: 'Ancien-1', createdAt: Date.now() },
  })).ok, true)

  const pending = await send({ type: 'pending-candidate' })
  assert.deepEqual(pending.data.candidate, {
    origin: 'https://example.com', username: '', action: 'update', label: 'Epic Games',
  })
  assert.equal(JSON.stringify(pending).includes('Ancien-1'), false)
  assert.equal(apiCalls.at(-1).body.previousPassword, 'Ancien-1')
  await send({ type: 'dismiss-pending-candidate' })
})

test('un compte introuvable ou ambigu n’affiche aucune proposition', async () => {
  apiFailure = { code: 'invalid_candidate', message: 'Cette connexion ne peut pas être enregistrée.' }
  try {
    await send({
      type: 'stage-candidate',
      payload: { origin: 'https://example.com', username: '', password: 'Nouveau-2', previousPassword: 'Ancien-1', createdAt: Date.now() },
    })
    assert.deepEqual(await send({ type: 'pending-candidate' }), { ok: true, data: { pending: false } })
    assert.equal(Object.keys(session).some((key) => key.startsWith('clavePending:')), false)
  } finally {
    apiFailure = null
  }
})

test('un service local qui ne connaît pas le jeton ne reçoit aucune donnée', async () => {
  const leaked = []
  const previousFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    leaked.push({ url, init })
    if (url.endsWith('/hello')) {
      return { ok: true, async json() { return { serverNonce: 'imposteur', proof: '00'.repeat(32) } } }
    }
    return { ok: true, async json() { return { username: 'x', password: 'y' } } }
  }
  try {
    const refused = await new Promise((resolve) => listener(
      { type: 'credential', payload: { category: 'Perso', index: 0 } },
      { tab: { id: 7 }, url: 'https://example.com/login' },
      resolve,
    ))
    assert.equal(refused.ok, false)
    assert.equal(refused.error.code, 'untrusted_server')
    assert.equal(leaked.length, 1)
    assert.equal(JSON.stringify(leaked).includes(TOKEN), false)
  } finally {
    globalThis.fetch = previousFetch
  }
})

test('une iframe d’une autre origine que la page ne reçoit aucun identifiant', async () => {
  const refused = await new Promise((resolve) => listener(
    { type: 'credential', payload: { category: 'Perso', index: 0 } },
    { tab: { id: 7, url: 'https://example.com/' }, frameId: 3, url: 'https://pub.example.net/frame' },
    resolve,
  ))
  assert.equal(refused.ok, false)
  assert.equal(refused.error.code, 'cross_origin_frame')

  const allowed = await new Promise((resolve) => listener(
    { type: 'matches', payload: {} },
    { tab: { id: 7, url: 'https://example.com/' }, frameId: 3, url: 'https://example.com/login-frame' },
    resolve,
  ))
  assert.equal(allowed.ok, true)
})
