import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, webcrypto } from 'node:crypto'
import { readFile } from 'node:fs/promises'

import { createShareServer, createSecretStore, validateCreation, MAX_TTL_SECONDS } from '../../share-server/server.js'
import { decryptPayload as decryptWorkerPayload } from '../../cloudflare-worker/src/public/viewer.js'
import { decryptPayload } from '../../share-server/public/viewer.js'
import { allowed, readJson } from '../../cloudflare-worker/src/request.js'

test('le Worker limite les octets reçus même sans taille annoncée', async () => {
  const request = (value) => new Request('https://example.test/', { method: 'POST', body: JSON.stringify(value) })
  const exact = 'é'.repeat(8191)
  assert.equal(await readJson(request(exact)), exact)
  const large = request(exact + 'a')
  assert.equal(large.headers.has('content-length'), false)
  await assert.rejects(readJson(large), { status: 413 })
  const invalid = new Request('https://example.test/', { method: 'POST', body: '{' })
  await assert.rejects(readJson(invalid), { status: 400 })
})

test('le Worker suspend le partage si la limitation de débit est indisponible', async () => {
  const request = new Request('https://example.test/')
  await assert.rejects(allowed(undefined, request), { status: 503 })
  await assert.rejects(allowed({ limit: async () => { throw new Error() } }, request), { status: 503 })
  assert.equal(await allowed({ limit: async () => ({ success: false }) }, request), false)
  assert.equal(await allowed({ limit: async () => ({ success: true }) }, request), true)
})

test('le déchiffreur hors ligne correspond aux empreintes publiées et à sa politique de sécurité', async () => {
  const dir = new URL('../../share-server/', import.meta.url)
  const html = await readFile(new URL('offline/dechiffreur-clave.html', dir), 'utf8')
  const doc = await readFile(new URL('README.md', dir), 'utf8')
  assert.ok(doc.includes(createHash('sha256').update(html).digest('hex')))
  assert.ok(!html.includes("'unsafe-inline'"))
  for (const tag of ['script', 'style']) {
    const body = html.split(`<${tag}>`)[1].split(`</${tag}>`)[0]
    const hash = createHash('sha256').update(body).digest('base64')
    assert.ok(html.includes(`${tag}-src 'sha256-${hash}'`))
  }
})

async function withServer(options, run) {
  const { server } = createShareServer(options)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    await run(base)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

function post(url, body) {
  return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
}

test('un secret ne peut être révélé qu’une seule fois', async () => {
  await withServer({}, async (base) => {
    const created = await post(`${base}/api/secrets`, { ciphertext: 'abc_DEF-123', ttl: 3600 })
    assert.equal(created.status, 201)
    const { id } = await created.json()
    assert.match(id, /^[A-Za-z0-9_-]{22}$/)

    const first = await fetch(`${base}/api/secrets/${id}/reveal`, { method: 'POST' })
    assert.equal(first.status, 200)
    assert.deepEqual(await first.json(), { ciphertext: 'abc_DEF-123' })

    const second = await fetch(`${base}/api/secrets/${id}/reveal`, { method: 'POST' })
    assert.equal(second.status, 404)
  })
})

test('ouvrir la page ne consomme pas le secret', async () => {
  await withServer({}, async (base) => {
    const { id } = await (await post(`${base}/api/secrets`, { ciphertext: 'abc', ttl: 3600 })).json()
    const page = await fetch(`${base}/s/${id}`)
    assert.equal(page.status, 200)
    assert.match(page.headers.get('content-security-policy'), /default-src 'none'/)
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer')
    assert.equal(page.headers.get('cache-control'), 'no-store')
    const reveal = await fetch(`${base}/api/secrets/${id}/reveal`, { method: 'POST' })
    assert.equal(reveal.status, 200)
  })
})

test('les secrets expirés sont refusés', () => {
  let now = 1_000_000
  const store = createSecretStore({ now: () => now })
  const { id } = store.put('abc', 300)
  now += 301_000
  assert.equal(store.take(id), null)
})

test('la validation refuse les durées et contenus invalides', () => {
  assert.equal(validateCreation({ ciphertext: 'abc', ttl: 3600 }), '')
  assert.ok(validateCreation({ ciphertext: 'abc', ttl: 60 }))
  assert.ok(validateCreation({ ciphertext: 'abc', ttl: MAX_TTL_SECONDS + 1 }))
  assert.ok(validateCreation({ ciphertext: 'a b', ttl: 3600 }))
  assert.ok(validateCreation({ ciphertext: 'a'.repeat(50_000), ttl: 3600 }))
})

test('la création est limitée par adresse', async () => {
  await withServer({ createLimit: 2 }, async (base) => {
    for (let i = 0; i < 2; i += 1) assert.equal((await post(`${base}/api/secrets`, { ciphertext: 'abc', ttl: 3600 })).status, 201)
    assert.equal((await post(`${base}/api/secrets`, { ciphertext: 'abc', ttl: 3600 })).status, 429)
  })
})

test('la page de consultation déchiffre le format produit par Clave', async () => {
  const toB64Url = (bytes) => Buffer.from(bytes).toString('base64url')
  const key = webcrypto.getRandomValues(new Uint8Array(32))
  const nonce = webcrypto.getRandomValues(new Uint8Array(12))
  const cryptoKey = await webcrypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt'])
  const payload = { v: 1, title: 'GitHub', password: 's3cret!' }
  const encrypted = new Uint8Array(await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, cryptoKey, new TextEncoder().encode(JSON.stringify(payload))))
  const blob = new Uint8Array([...nonce, ...encrypted])

  assert.deepEqual(await decryptPayload(toB64Url(blob), toB64Url(key)), payload)
  assert.deepEqual(await decryptWorkerPayload(toB64Url(blob), toB64Url(key)), payload)
  for (const decrypt of [decryptPayload, decryptWorkerPayload]) {
    const corrupted = blob.slice()
    corrupted[13] ^= 1
    await assert.rejects(decrypt(toB64Url(corrupted), toB64Url(key)))
    await assert.rejects(decrypt('a'.repeat(50_000), toB64Url(key)), /Contenu invalide/)
    await assert.rejects(decrypt(toB64Url(blob), 'invalide'), /Clé invalide/)
  }
  const wrongKey = toB64Url(webcrypto.getRandomValues(new Uint8Array(32)))
  await assert.rejects(decryptPayload(toB64Url(blob), wrongKey))
})

test('le serveur borne le stockage et libère la place dès la lecture', async () => {
  await withServer({ maxSecrets: 1 }, async (base) => {
    const create = () => post(`${base}/api/secrets`, { ciphertext: 'abc', ttl: 300 })
    const { id } = await (await create()).json()
    assert.equal((await create()).status, 503)
    const reveal = () => fetch(`${base}/api/secrets/${id}/reveal`, { method: 'POST' })
    const results = await Promise.all([reveal(), reveal()])
    assert.deepEqual(results.map(({ status }) => status).sort(), [200, 404])
    assert.equal((await create()).status, 201)
  })
})
