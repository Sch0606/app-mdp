import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sessionResponse } from '../../src/portail/sessionWorker.js'

const site = 'https://portail.clave.fr'
const key = 'sb_publishable_test_local_uniquement'
const cookie = '__Host-clave-session=session-initiale'
const user = {
  id: 'compte-fictif', email: 'web@example.invalid', email_confirmed_at: '2027-01-01',
  factors: [{ friendly_name: 'Téléphone', status: 'verified', id: 'identifiant-interne' }],
}

function request(action, headers = {}, body = JSON.stringify({ action })) {
  return new Request(site + '/session', {
    method: 'POST', body,
    headers: { Origin: site, 'X-Clave-Session': '1', 'Content-Type': 'application/json', Cookie: cookie, ...headers },
  })
}

function auth({ profile = user, claims = {}, failure, calls = [] } = {}) {
  const payload = { sub: user.id, aal: 'aal2', amr: [{ method: 'password' }], ...claims }
  const access = 'test.' + Buffer.from(JSON.stringify(payload)).toString('base64url') + '.fictif'
  return async (url, options) => {
    const path = new URL(url).pathname + new URL(url).search
    calls.push(path)
    assert.equal(options.headers.apikey, key)
    assert.equal(options.redirect, 'manual')
    if (path === '/auth/v1/token?grant_type=refresh_token') {
      assert.deepEqual(JSON.parse(options.body), { refresh_token: 'session-initiale' })
      if (failure) return new Response(null, { status: failure })
      return Response.json({ access_token: access, refresh_token: 'session-renouvelee' })
    }
    assert.equal(options.headers.Authorization, 'Bearer ' + access)
    if (path === '/auth/v1/user') return Response.json(profile)
    if (path === '/auth/v1/logout?scope=local') return new Response(null, { status: 204 })
    if (path === '/rest/v1/rpc/clave_profile_photo') {
      assert.deepEqual(JSON.parse(options.body), { p_action: 'lire' })
      return Response.json({ photo: 'data:image/png;base64,iVBORw0KGgo=' })
    }
    throw new Error('Appel non prévu')
  }
}

test('la session refuse les autres origines, les requêtes simples et les corps trop grands', async () => {
  const calls = []
  for (const [req, status] of [
    [new Request(site + '/session'), 403],
    [request('reprendre', { Origin: 'https://clave.fr' }), 403],
    [request('fermer', { 'X-Clave-Session': '' }), 403],
    [request('connecter', { 'Content-Type': 'text/plain' }), 403],
    [request('reprendre', {}, ' '.repeat(4097)), 413],
    [request('reprendre', {}, '{'), 400],
    [request('autre'), 400],
  ]) {
    const res = await sessionResponse(req, key, auth({ calls }))
    assert.equal(res.status, status)
    assert.equal(res.headers.has('Set-Cookie'), false)
  }
  const empty = await sessionResponse(request('reprendre', { Cookie: '' }), key, auth({ calls }))
  assert.deepEqual(await empty.json(), { account: null })
  assert.deepEqual(calls, [])
})

test('le navigateur reçoit uniquement la miniature, l’adresse et les noms des facteurs vérifiés', async () => {
  for (const req of [
    request('connecter', { Cookie: '' }, JSON.stringify({ action: 'connecter', refresh: 'session-initiale' })),
    request('reprendre'),
  ]) {
    const res = await sessionResponse(req, key, auth())
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('Cache-Control'), 'private, no-store')
    assert.equal(res.headers.get('Set-Cookie'),
      '__Host-clave-session=session-renouvelee; Path=/; Max-Age=2592000; HttpOnly; Secure; SameSite=Strict')
    assert.deepEqual(await res.json(), {
      account: { email: user.email, factors: [{ id: 0, name: 'Téléphone' }], photo: 'data:image/png;base64,iVBORw0KGgo=' },
    })
  }
})

test('la reprise exige un compte confirmé et la double authentification si elle est activée', async () => {
  for (const config of [
    { claims: { aal: 'aal1' } }, { claims: { sub: 'autre' } },
    { claims: { amr: [{ method: 'recovery' }] } }, { profile: { ...user, email_confirmed_at: null } },
    { profile: { ...user, is_anonymous: true } }, { failure: 400 },
  ]) {
    const calls = []
    const res = await sessionResponse(request('reprendre'), key, auth({ ...config, calls }))
    assert.deepEqual(await res.json(), { account: null })
    assert.match(res.headers.get('Set-Cookie'), /Max-Age=0;/)
    assert.ok(!calls.some(path => path.startsWith('/rest/')))
  }
})

test('une panne temporaire ne supprime pas la session et la déconnexion reste possible', async () => {
  const unavailable = auth({ failure: 503 })
  const retry = await sessionResponse(request('reprendre'), key, unavailable)
  assert.equal(retry.status, 503)
  assert.equal(retry.headers.has('Set-Cookie'), false)
  const local = await sessionResponse(request('fermer'), key, unavailable)
  assert.match(local.headers.get('Set-Cookie'), /Max-Age=0;/)
  assert.deepEqual(await local.json(), { account: null, revoked: false })
  const calls = []
  const closed = await sessionResponse(request('fermer'), key, auth({ calls }))
  assert.match(closed.headers.get('Set-Cookie'), /Max-Age=0;/)
  assert.deepEqual(await closed.json(), { account: null, revoked: true })
  assert.deepEqual(calls, ['/auth/v1/token?grant_type=refresh_token', '/auth/v1/logout?scope=local'])
})
