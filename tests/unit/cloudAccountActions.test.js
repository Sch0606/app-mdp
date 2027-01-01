import test from 'node:test'
import assert from 'node:assert/strict'
import { account } from '../../supabase/functions/clave-gateway/account.js'

async function run(action, { protectedAccount = false, wrong = false, admin = 'sb_secret_fictif', captchaToken, expired } = {}) {
  const url = 'https://example.invalid/auth/v1'
  const sub = crypto.randomUUID()
  const session_id = crypto.randomUUID()
  const claims = { sub, session_id, iss: url, aud: 'authenticated', role: 'authenticated',
    exp: Math.floor(Date.now() / 1000) + 60, is_anonymous: false, aal: protectedAccount ? 'aal2' : 'aal1',
    amr: [{ method: 'password' }, ...(protectedAccount ? [{ method: 'totp' }] : [])] }
  const user = { id: sub, email: 'test@example.invalid', is_anonymous: false, email_confirmed_at: 'today',
    factors: protectedAccount ? [{ factor_type: 'totp', status: 'verified' }] : [] }
  const body = JSON.stringify({ action, value: '123456', captchaToken })
  const request = new Request(url, { method: 'POST', body, headers: {
    authorization: 'Bearer a.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.b',
    'content-length': String(body.length),
  } })
  const calls = []
  const requests = []
  const send = async (target, options) => {
    const path = target.slice(url.length)
    requests.push({ path, ...options })
    calls.push(path)
    if (path === '/user') return Response.json(user)
    if (expired) return Response.json({ error_code: 'captcha_failed', msg: 'détail confidentiel' }, { status: 400 })
    if (path === '/verify' || path.startsWith('/token')) return wrong
      ? new Response(null, { status: 400 }) : Response.json({ user, access_token: 'temporary' })
    if (options.method === 'DELETE') assert.equal(path, '/admin/users/' + sub)
    return Response.json({})
  }
  const connect = async () => ({ query: async sql => {
    if (sql.startsWith('insert')) calls.push('grant')
    return { rowCount: 1 }
  }, end: async () => {} })
  const response = await account(request, url, 'sb_publishable_fictif', connect, admin, send)
  if (expired) assert.deepEqual(await response.json(), { error_code: 'captcha_failed' })
  for (const { path, headers, body } of requests) {
    if (path.startsWith('/admin/')) {
      assert.equal(headers.apikey, 'sb_secret_fictif')
      assert.equal(headers.Authorization, undefined)
    } else {
      assert.equal(headers.apikey, 'sb_publishable_fictif')
      assert.ok(!headers.Authorization?.includes('sb_secret_'))
    }
    if (body && captchaToken) {
      assert.equal(JSON.parse(body).gotrue_meta_security?.captcha_token,
        path === '/otp' || path.startsWith('/token') ? captchaToken : undefined)
    }
  }
  return { status: response.status, calls }
}

test('la passerelle refuse une ancienne clé administrative et réserve le CAPTCHA aux requêtes Auth concernées', async () => {
  assert.deepEqual(await run('delete', { admin: 'ancien-format' }), { status: 503, calls: ['/user'] })
  for (const action of ['delete', 'send', 'verify']) {
    assert.equal((await run(action, { captchaToken: 'preuve-fictive' })).status, 200)
    assert.deepEqual(await run(action, { captchaToken: 'x'.repeat(2049) }), { status: 400, calls: [] })
  }
})

test('un refus Turnstile ne déclenche pas la suppression et ne devient pas un mot de passe incorrect', async () => {
  for (const action of ['delete', 'send']) {
    const result = await run(action, { captchaToken: 'preuve-expiree', expired: true })
    assert.equal(result.status, 400)
    assert.deepEqual(result.calls, ['/user', action === 'delete' ? '/token?grant_type=password' : '/otp'])
  }
})

test('la suppression vérifie le mot de passe avant de supprimer uniquement le compte courant', async () => {
  const refused = await run('delete', { wrong: true })
  assert.equal(refused.status, 403)
  assert.deepEqual(refused.calls, ['/user', '/token?grant_type=password'])
  const ok = await run('delete', { protectedAccount: true })
  assert.equal(ok.status, 200)
  assert.match(ok.calls.at(-1), /^\/admin\/users\//)
})

test('le code par e-mail est réservé aux comptes sans facteur et doit être valide', async () => {
  for (const action of ['send', 'verify']) {
    assert.deepEqual(await run(action, { protectedAccount: true }), { status: 403, calls: ['/user'] })
  }
  assert.equal((await run('send')).calls.at(-1), '/otp')
  assert.equal((await run('verify', { wrong: true })).status, 403)
  assert.equal((await run('verify')).calls.at(-1), 'grant')
})
