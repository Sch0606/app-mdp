import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { test } from 'node:test'
import { authentication, gateway, openClient } from '../../supabase/functions/clave-gateway/gateway.js'
import { authorize, digest, encode, id, transport, validate } from '../../supabase/functions/clave-gateway/protocol.js'

const origin = 'https://auth.invalid/auth/v1'
const vault = '00000000-0000-4000-8000-000000000003'
const actor = '00000000-0000-4000-8000-000000000004'
const nonce = '00000000-0000-4000-8000-000000000005'
const claims = {
  sub: '00000000-0000-4000-8000-000000000002', session_id: '00000000-0000-4000-8000-000000000006',
  iss: origin, exp: 4102444800, aal: 'aal2', aud: 'authenticated', role: 'authenticated',
  is_anonymous: false, amr: [{ method: 'password' }, { method: 'totp' }],
}
const scope = { project: Array(16).fill(1), account: id(claims.sub), vault: id(vault) }
const challenge = JSON.stringify({ op: 'challenge', vault })
const request = (raw = challenge, jwt = claims) => new Request('https://local.invalid/clave-gateway', {
  method: 'POST', headers: { 'Content-Type': 'application/json',
    Authorization: 'Bearer test.' + Buffer.from(JSON.stringify(jwt)).toString('base64url') + '.fictif' },
  body: raw,
})
const user = { id: claims.sub, email_confirmed_at: '2026-01-01', is_anonymous: false,
  factors: [{ factor_type: 'totp', status: 'verified' }] }
const auth = (profile = user, status = 200) => authentication(origin, 'clé fictive', async (url, opts) => {
  assert.equal(url, origin + '/user')
  assert.equal(opts.redirect, 'error')
  return Response.json(profile, { status })
})

test('la passerelle recoupe le jeton avec Auth et refuse les autres formes de session', async () => {
  assert.equal((await auth()(request())).sub, claims.sub)
  for (const change of [{ sub: actor }, { role: 'service_role' }, { is_anonymous: true },
    { exp: 1 }, { iss: 'https://autre.invalid' }, { aud: 'anon' }, { aal: 'aal1' },
    { session_id: null }, { amr: [{ method: 'recovery' }, { method: 'totp' }] }]) {
    await assert.rejects(auth()(request(challenge, { ...claims, ...change })))
  }
  await assert.rejects(auth(user, 401)(request()))
  await assert.rejects(auth({ ...user, is_anonymous: true })(request()))
  await assert.rejects(auth({ ...user, factors: [] })(request()))
})

test('entrée stricte, erreurs opaques et aucun recours à un rôle de service', async () => {
  let opened = 0
  const connect = async () => { opened++; throw new Error('détail confidentiel') }
  const run = gateway({ authenticate: auth(), connect })
  for (const raw of [challenge + ' ', challenge.replace('{', '{"vault":"x",'),
    challenge.replace('{', '{"owner_id":"x",'), challenge.replace('challenge', 'write'),
    'x'.repeat(524289)]) {
    assert.equal((await run(request(raw))).status, 400)
  }
  assert.equal((await gateway({ authenticate: auth(user, 401), connect })(request())).status, 401)
  assert.equal(opened, 0)
  const response = await run(request())
  assert.equal(response.status, 503)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await response.json(), { erreur: 'Requête refusée.' })
  assert.equal(opened, 1)
})

test('un dépassement annoncé est refusé après lecture bornée, avant Auth et PostgreSQL', async () => {
  let calls = 0
  const unexpected = () => { calls++; throw new Error('Appel inattendu') }
  const run = gateway({ authenticate: unexpected, connect: unexpected })
  const oversized = body => new Request('https://local.invalid/clave-gateway', {
    method: 'POST', duplex: 'half', body,
    headers: { 'Content-Type': 'application/json', 'Content-Length': '524289' },
  })
  let chunks = 0
  let cancelled = false
  const stream = new ReadableStream({
    pull(controller) {
      chunks++
      controller.enqueue(new Uint8Array(chunks === 1 ? 524288 : 1))
    },
    cancel() { cancelled = true },
  }, { highWaterMark: 0 })
  const response = await run(oversized(stream))
  assert.equal(response.status, 400)
  assert.deepEqual(await response.json(), { erreur: 'Requête refusée.' })
  assert.equal(chunks, 2)
  assert.equal(cancelled, true)
  // Une taille déclarée excessive reste éliminatoire, même avec un JSON valide.
  assert.equal((await run(oversized(challenge))).status, 400)
  const stalled = new ReadableStream({ cancel() { cancelled = true } })
  cancelled = false
  assert.equal((await run(oversized(stalled))).status, 400)
  assert.equal(cancelled, true)
  assert.equal(calls, 0)
})

test('chaque échec de connexion ferme son propre client sans exposer l’erreur du pilote', async () => {
  const calls = []
  let attempts = 0
  const run = gateway({
    authenticate: auth(),
    connect: () => {
      const attempt = ++attempts
      return openClient({
        async connect() { calls.push(['connexion', attempt]); throw new Error('Détail du pilote') },
        async end() { calls.push(['fermeture', attempt]); throw new Error('Connexion perdue') },
      })
    },
  })
  for (let i = 0; i < 2; i++) {
    const response = await run(request())
    assert.equal(response.status, 503)
    assert.deepEqual(await response.json(), { erreur: 'Requête refusée.' })
  }
  assert.deepEqual(calls, [['connexion', 1], ['fermeture', 1], ['connexion', 2], ['fermeture', 2]])
})

test('perte de l’accusé PostgreSQL, aucune réponse de succès et fermeture de la connexion', async () => {
  const calls = []
  const run = gateway({
    project: actor, authenticate: auth(),
    connect: async () => ({
      query: async sql => {
        calls.push(sql)
        if (sql === 'commit') throw new Error('détail confidentiel')
        return { rows: [sql.includes('as restricted') ? { restricted: true } : { nonce }] }
      },
      end: async () => { calls.push('fermeture') },
    }),
  })
  const response = await run(request())
  assert.equal(response.status, 503)
  assert.deepEqual(await response.json(), { erreur: 'Résultat incertain. Vérifiez l’état avant de réessayer.' })
  assert.deepEqual(calls.slice(-3), ['commit', 'rollback', 'fermeture'])
  assert.ok(calls.includes('set local role clave_verifier'))
})

test('un rôle SQL trop puissant interdit de transmettre les données de session', async () => {
  const calls = []
  const run = gateway({
    authenticate: auth(),
    connect: async () => ({
      query: async sql => {
        calls.push(sql)
        return { rows: [{ restricted: false }] }
      },
      end: async () => {},
    }),
  })
  const missing = request()
  missing.headers.delete('authorization')
  assert.equal((await run(missing)).status, 401)
  assert.equal(calls.length, 0)
  assert.equal((await run(request())).status, 403)
  assert.equal(calls[1], 'set local role clave_verifier')
  assert.ok(calls.every(sql => !sql.includes('set_config')))
  assert.equal(calls.at(-1), 'rollback')
})

test('preuve de lecture liée au périmètre, à la session, à la tête, au défi et à l’opération', async () => {
  const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const signing = new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey))
  const head = { number: 2, hash: Array(32).fill(2) }
  const state = { seq: 2, head_hash: head.hash, signing, device_role: 'Member' }
  const body = { op: 'batch', vault, actor, nonce, head, data: null, signature: null }
  const sign = async packet => [...new Uint8Array(await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey,
    encode('transport', transport(scope, claims.session_id, packet))))]
  body.signature = await sign(body)
  validate(body)
  const check = (packet, session = claims.session_id, context = scope, row = state) =>
    authorize(context, session, packet, row)
  await check(body)
  for (const change of [{ op: 'history' }, { actor: vault }, { nonce: actor },
    { head: { ...head, number: 1 } }, { signature: Array(64).fill(0) }]) {
    await assert.rejects(check({ ...body, ...change }))
  }
  await assert.rejects(check(body, actor))
  await assert.rejects(check(body, undefined, { ...scope, account: id(actor) }))
  await assert.rejects(check(body, undefined, scope, { ...state, device_role: null }))
  const point = { ...body, op: 'point', data: '2026-12-26' }
  point.signature = await sign(point)
  await assert.rejects(check(point))
  await check(point, undefined, scope, { ...state, device_role: 'Admin' })
})

test('la lecture conditionnelle signe la révision confirmée et son empreinte', async () => {
  const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const signing = new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey))
  const head = { number: 2, hash: Array(32).fill(2) }
  const state = { seq: 2, head_hash: head.hash, signing, device_role: 'Member', epoch: 1 }
  const known = { revision: '9007199254740993', digest: 'a'.repeat(64) }
  const body = { op: 'pull', vault, actor, nonce, head, data: { epoch: 1, known }, signature: null }
  body.signature = [...new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' },
    keys.privateKey, encode('transport', transport(scope, claims.session_id, body))))]
  validate(body)
  await authorize(scope, claims.session_id, body, state)
  for (const patch of [{ revision: '0' }, { revision: 1 }, { revision: '02' }, { revision: '9223372036854775808' },
    { digest: 'abc' }, { document: 'AA==' }]) {
    assert.throws(() => validate({ ...body, data: { epoch: 1, known: { ...known, ...patch } } }))
  }
  for (const patch of [{ revision: '1' }, { digest: 'c'.repeat(64) }]) {
    await assert.rejects(authorize(scope, claims.session_id, { ...body, data: { epoch: 1, known: { ...known, ...patch } } }, state))
  }
})

test('la publication lie les deux révisions exactes, la génération et le SHA-256 au transport v1', async () => {
  const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const signing = new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey))
  const head = { number: 2, hash: Array(32).fill(2) }
  const state = { seq: 2, head_hash: head.hash, signing, device_role: 'Member', epoch: 1 }
  const data = { epoch: 1, base: '9007199254740993', revision: '9007199254740994', digest: 'c'.repeat(64) }
  const body = { op: 'publish', vault, actor, nonce, head, data, signature: null, document: 'AA==' }
  body.signature = [...new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' },
    keys.privateKey, encode('transport', transport(scope, claims.session_id, body))))]
  validate(body)
  await authorize(scope, claims.session_id, body, state)
  for (const patch of [{ epoch: 2 }, { base: '2', revision: '3' }, { digest: 'd'.repeat(64) }]) {
    await assert.rejects(authorize(scope, claims.session_id, { ...body, data: { ...data, ...patch } }, state))
  }
  for (const patch of [{ base: 1 }, { base: '-1' }, { revision: '01' }, { revision: '9007199254740995' },
    { base: '9223372036854775807', revision: '9223372036854775808' }, { digest: 'a' }, { epoch: 0 }]) {
    assert.throws(() => validate({ ...body, data: { ...data, ...patch } }))
  }
  await assert.rejects(authorize(scope, actor, body, state))
  await assert.rejects(authorize(scope, claims.session_id, body, { ...state, device_role: null }))
})

test('un transport signé ne remplace ni la décision, ni la réponse du candidat, ni le lot engagé', async () => {
  const keys = () => crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const admin = await keys()
  const candidate = await keys()
  const publicKey = async key => new Uint8Array(await crypto.subtle.exportKey('raw', key.publicKey))
  const sign = async (domain, value, key = admin) => [...new Uint8Array(await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' }, key.privateKey, encode(domain, value)))]
  const head = { number: 2, hash: Array(32).fill(2) }
  const state = { seq: 2, head_hash: head.hash, signing: await publicKey(admin), device_role: 'Admin',
    epoch: 1, candidate_key: await publicKey(candidate) }
  const envelope = { kem: Array(1088).fill(1), nonce: Array(12).fill(2), ciphertext: Array(48).fill(3) }
  const challenge = { head, admin: id(actor), candidate: id(nonce), envelope }
  const fingerprint = await digest('comparison', [[scope, head, id(actor), id(nonce)], envelope])
  challenge.signature = await sign('challenge', fingerprint)
  const response = Array(32).fill(4)
  const proof = { candidate: id(nonce), challenge: fingerprint, response,
    signature: await sign('answer', [head, id(actor), fingerprint, response], candidate) }
  const change = { parent: head, at: 123, actor: id(actor), epoch: 1, action: { Grant: proof } }
  const distribution = [[id(actor), structuredClone(envelope)], [id(nonce), structuredClone(envelope)]]
  const batch = await digest('batch', distribution)
  const original = { entry: { change, batch, signature: await sign('entry', [scope, change, batch]) }, distribution, challenge }
  const submit = async data => {
    const body = { op: 'append', vault, actor, nonce, head, data }
    body.signature = await sign('transport', transport(scope, claims.session_id, body))
    validate(body)
    return authorize(scope, claims.session_id, body, state)
  }
  assert.equal((await submit(original)).number, 3)
  for (const change of [
    p => { p.entry.signature[0] ^= 1 },
    p => { p.challenge.signature[0] ^= 1 },
    p => { p.challenge.envelope.kem[0] ^= 1 },
    p => { p.distribution[1][1].ciphertext[0] ^= 1 },
    p => { p.challenge = null },
  ]) {
    const data = structuredClone(original)
    change(data)
    await assert.rejects(submit(data))
  }
  proof.response[0] ^= 1
  original.entry.signature = await sign('entry', [scope, change, batch])
  await assert.rejects(submit(original))
})
