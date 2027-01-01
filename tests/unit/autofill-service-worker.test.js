import 'fake-indexeddb/auto'
import { loadPairing } from '../../browser-extension/pairing.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'
import { openResponse } from '../../browser-extension/channel.js'

const session = { 'clavePending:42': { password: 'ancienne-proposition' } }
let onRemoved
const restricted = []
let listener
let pairingToken = 'T'.repeat(48)
let status = { enabled: true, unlocked: true, session: 'session' }
let apiAction = 'save'

globalThis.chrome = {
  tabs: { onRemoved: { addListener(callback) { onRemoved = callback } } },
  storage: {
    local: {
      async setAccessLevel({ accessLevel }) { restricted.push(accessLevel) },
      async get() { return { pairingToken } },
      async remove(key) { if (key === 'pairingToken') pairingToken = '' },
    },
    session: {
      async setAccessLevel() {},
      async set(values) { Object.assign(session, values) },
      async getKeys() { return Object.keys(session) },
      async get(key) { return { [key]: session[key] } },
      async remove(key) { for (const id of [key].flat()) delete session[id] },
    },
  },
  runtime: {
    getURL(path) { return 'chrome-extension://test/' + path },
    onMessage: {
      addListener(callback) { listener = callback },
    },
  },
}

let apiFailure = null
// Réponses successives de Clave à la vérification d’identité.
let identity = []
const apiCalls = []
const TOKEN = 'T'.repeat(48)

test('le code historique est retiré après migration vers deux clés non exportables', async () => {
  await loadPairing()
  assert.equal(pairingToken, '')
  const { signing, channel } = await loadPairing()
  for (const key of [signing, channel]) {
    assert.equal(key.extractable, false)
    await assert.rejects(crypto.subtle.exportKey('raw', key))
  }
})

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
    assert.equal(init.redirect, 'error')
    assert.equal(init.credentials, 'omit')
    if (url.endsWith('/hello')) {
      const { clientNonce } = JSON.parse(init.body)
      const serverNonce = String(++counter).padStart(48, 'N')
      issued.add(serverNonce)
      const proof = await hmac(`clave-server-v2|${clientNonce}|${serverNonce}`, secret)
      return { ok: true, async json() { return { serverNonce, proof } } }
    }
    const nonce = init.headers['X-Clave-Nonce']
    const route = new URL(url).pathname
    assert.match(route, /^\/v2\//)
    const expected = await hmac(`clave-client-v2|${nonce}|${route}|${init.body}`, secret)
    assert.equal(issued.delete(nonce), true, 'défi inconnu ou réutilisé')
    assert.equal(init.headers['X-Clave-Auth'], expected)
    assert.equal(JSON.stringify(init.headers).includes(TOKEN), false, 'le jeton ne doit jamais être envoyé')
    const key = (direction) => hkdfSync('sha256', secret, nonce, 'clave-autofill-v2|' + direction, 32)
    assert.deepEqual(Object.keys(JSON.parse(init.body)), ['sealed'])
    const data = Buffer.from(JSON.parse(init.body).sealed, 'base64')
    const decrypt = createDecipheriv('aes-256-gcm', key('request'), data.subarray(0, 12))
    decrypt.setAAD(Buffer.from(route))
    decrypt.setAuthTag(data.subarray(-16))
    const body = Buffer.concat([decrypt.update(data.subarray(12, -16)), decrypt.final()]).toString()
    const response = await handler(url, { ...init, body })
    if (!response.ok) return response
    const iv = randomBytes(12)
    const encrypt = createCipheriv('aes-256-gcm', key('response'), iv)
    encrypt.setAAD(Buffer.from(route))
    const ciphertext = encrypt.update(JSON.stringify(await response.json()))
    const sealed = Buffer.concat([iv, ciphertext, encrypt.final(), encrypt.getAuthTag()]).toString('base64')
    return { ok: true, async json() { return { sealed } } }
  }
}

globalThis.fetch = fakeClave(async (url, init) => {
  apiCalls.push({ url, body: JSON.parse(init.body) })
  if (url.endsWith('/status')) return { ok: true, async json() { return status } }
  if (/\/verif(y|ication)$/.test(url)) return { ok: true, async json() { return { state: identity.shift() || 'verified' } } }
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

const { checkProposals } = await import('../../browser-extension/service-worker.js')

test('le canal v2 accepte la réponse de référence Rust et refuse les autres contextes', async () => {
  const token = 'T'.repeat(48)
  const nonce = 'N'.repeat(48)
  const sealed = 'CQkJCQkJCQkJCQkJpcB3cMQ0h7QXlTJq5BjjXf+1rGGbRVWKjrPpvCbNlgBWrQ=='
  const read = (envelope, route = '/v2/status') => openResponse(token, nonce, route, envelope)
  assert.deepEqual(await read({ sealed }), { exemple: 'clé' })
  await assert.rejects(read({ sealed }, '/v2/credential'), { code: 'untrusted_server' })
  await assert.rejects(read({ sealed: sealed.replace('pcB3', 'qcB3') }), { code: 'untrusted_server' })
  await assert.rejects(read({ password: 'texte en clair' }), { code: 'untrusted_server' })
})

function send(message, url = message.payload?.origin || 'https://example.com/login') {
  return new Promise((resolve, reject) => {
    const keptOpen = listener({ session: 'session', ...message }, { tab: { id: 42 }, url }, resolve)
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
  assert.deepEqual(session, {})
  const pending = await send({ type: 'pending-candidate' })

  assert.deepEqual(pending, {
    ok: true,
    data: {
      pending: true,
      id: pending.data.id,
      candidate: {
        origin: 'https://example.com',
        username: 'lea@example.fr',
        action: 'save',
      },
    },
  })
  assert.equal(JSON.stringify(pending).includes('Secret-123!'), false)

  assert.equal((await send({ type: 'save-pending-candidate', id: pending.data.id })).ok, true)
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

  const pending = await send({ type: 'pending-candidate' }, 'https://www.epicgames.com/account')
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
  await send({ type: 'dismiss-pending-candidate', id: pending.data.id })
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

test('les propositions sont limitées à leur origine et effacées à la fermeture de l’onglet', async () => {
  assert.deepEqual(restricted, ['TRUSTED_CONTEXTS'])
  apiAction = 'save'
  const payload = { username: 'test', password: 'secret', createdAt: Date.now() }
  await send({ type: 'stage-candidate', payload })
  apiCalls.length = 0
  const other = 'https://other.example.org'
  assert.equal((await send({ type: 'pending-candidate' }, other)).data.pending, false)
  assert.equal((await send({ type: 'save-pending-candidate' }, other)).ok, false)
  await send({ type: 'dismiss-pending-candidate' }, other)
  assert.equal(apiCalls.length, 0)
  assert.equal((await send({ type: 'pending-candidate' })).data.pending, true)
  onRemoved(42)
  assert.equal((await send({ type: 'pending-candidate' })).data.pending, false)
})

test('les cadres tiers ne peuvent pas préparer un enregistrement', async () => {
  const reply = await new Promise((resolve) => listener(
    { type: 'stage-username', payload: { username: 'test', createdAt: Date.now() } },
    { tab: { id: 7, url: 'https://example.com' }, frameId: 1, url: 'https://other.example.org' },
    resolve,
  ))
  assert.equal(reply.error.code, 'cross_origin_frame')
})

function stage(username) {
  return send({ type: 'stage-candidate', payload: { username, password: 'Test-seulement', createdAt: Date.now() } })
}

test('la confirmation est liée à la proposition affichée et ne sert qu’une fois', async () => {
  apiAction = 'save'
  await stage('A')
  const a = (await send({ type: 'pending-candidate' })).data
  await stage('B')
  const b = (await send({ type: 'pending-candidate' })).data
  assert.ok(a.id && b.id && a.id !== b.id)
  apiCalls.length = 0
  for (const id of [undefined, a.id]) {
    assert.equal((await send({ type: 'save-pending-candidate', id })).ok, false)
  }
  await send({ type: 'dismiss-pending-candidate', id: a.id })
  const results = await Promise.all([1, 2].map(() => send({ type: 'save-pending-candidate', id: b.id })))
  assert.equal(results.filter(r => r.ok).length, 1)
  assert.deepEqual(apiCalls.filter(c => c.url.endsWith('/save-candidate')).map(c => c.body.username), ['B'])
})

test('aucune proposition sans appairage, après verrouillage, changement de session ou désactivation', async () => {
  await new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase('clave-pairing')
    request.onsuccess = resolve
    request.onerror = reject
  })
  pairingToken = ''
  assert.equal((await stage('A')).ok, false)
  pairingToken = TOKEN
  assert.equal((await send({ type: 'pending-candidate' })).data.pending, false)
  const open = status
  for (const change of [{ unlocked: false }, { enabled: false }, { session: 'nouvelle' }]) {
    assert.equal((await stage('A')).ok, true)
    assert.equal(JSON.stringify(session).includes('Test-seulement'), false)
    status = { ...open, ...change }
    await checkProposals()
    assert.equal((await stage('B')).ok, false)
    status = open
    assert.equal((await send({ type: 'pending-candidate' })).data.pending, false)
  }
})

test('un compte n’est servi qu’après la vérification d’identité dans Clave', async () => {
  const previousFetch = globalThis.fetch
  const routes = []
  let states = ['pending', 'pending', 'verified']
  let verified = false
  globalThis.fetch = fakeClave(async (url, init) => {
    const route = url.split('/').at(-1)
    routes.push(route)
    if (route === 'credential') {
      return verified
        ? { ok: true, async json() { return { username: 'lea', password: 'Test-seulement' } } }
        : { ok: false, async json() { return { code: 'verification_required' } } }
    }
    if (route === 'verify') assert.deepEqual(JSON.parse(init.body), { origin: 'https://example.com' })
    const state = states.shift()
    verified = state === 'verified'
    return { ok: true, async json() { return { state } } }
  })
  try {
    const request = { type: 'credential', payload: { category: 'Perso', index: 0 } }
    assert.equal((await send(request)).data.password, 'Test-seulement')
    assert.deepEqual(routes, ['credential', 'verify', 'verification', 'verification', 'credential'])

    routes.length = 0
    assert.equal((await send(request)).ok, true)
    assert.deepEqual(routes, ['credential'])

    routes.length = 0
    verified = false
    states = ['pending', 'refused']
    const refused = await send(request)
    assert.equal(refused.error.code, 'verification_refused')
    assert.equal(refused.data, undefined)
    assert.deepEqual(routes, ['credential', 'verify', 'verification'])
  } finally {
    globalThis.fetch = previousFetch
  }
})

test('un refus n’enregistre rien et laisse la proposition disponible', async () => {
  apiAction = 'save'
  await stage('A')
  const { id } = (await send({ type: 'pending-candidate' })).data
  apiCalls.length = 0
  identity = ['refused']
  assert.equal((await send({ type: 'save-pending-candidate', id })).error.code, 'verification_refused')
  assert.equal(apiCalls.some(call => call.url.endsWith('/save-candidate')), false)
  assert.equal((await send({ type: 'save-pending-candidate', id })).ok, true)
  assert.equal(apiCalls.filter(call => call.url.endsWith('/save-candidate')).length, 1)
})

test('expiration active même sans consultation de la proposition', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  await stage('A')
  t.mock.timers.tick(120001)
  assert.equal((await send({ type: 'pending-candidate' })).data.pending, false)
})

test('un script resté en cache après une mise à jour se recharge une seule fois', async () => {
  const { readFile } = await import('node:fs/promises')
  const manifest = JSON.parse(await readFile(new URL('../../browser-extension/manifest.json', import.meta.url), 'utf8'))
  const { reloadIfStale } = await import('../../browser-extension/service-worker.js')
  const local = chrome.storage.local
  const { get, set } = local
  const stored = { pairingToken: 'conservé' }
  let reloads = 0
  let version = manifest.version
  local.get = async () => ({ ...stored })
  local.set = async values => { Object.assign(stored, values) }
  chrome.runtime.getManifest = () => ({ version })
  chrome.runtime.reload = () => { reloads += 1 }
  try {
    // Les deux numéros de version doivent être modifiés ensemble.
    assert.equal(await reloadIfStale(), false)
    version = '99.0.0'
    assert.equal(await reloadIfStale(), true)
    assert.equal(await reloadIfStale(), false)
    assert.equal(reloads, 1)
    assert.equal(stored.pairingToken, 'conservé')
  } finally {
    Object.assign(local, { get, set })
    delete chrome.runtime.getManifest
    delete chrome.runtime.reload
  }
})
