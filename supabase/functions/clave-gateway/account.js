import { authentication } from './gateway.js'

export async function account(request, url, key, connect, admin, send = fetch) {
  const reply = (status, error_code = 'denied') => Response.json(status === 200 || { error_code },
    { status, headers: { 'Cache-Control': 'no-store' } })
  try {
    if (request.method !== 'POST' || !(Number(request.headers.get('content-length')) > 0 &&
      Number(request.headers.get('content-length')) <= 8192)) return reply(400)
    const { action, value, captchaToken } = await request.json()
    if (captchaToken !== undefined && (typeof captchaToken !== 'string' ||
      !/^[!-~]{1,2048}$/.test(captchaToken))) return reply(400, 'captcha_failed')
    const security = captchaToken ? { gotrue_meta_security: { captcha_token: captchaToken } } : {}
    const auth = async (path, body, bearer, method = 'POST') => {
      const response = await send(url + path, {
        method, redirect: 'error', signal: AbortSignal.timeout(6000),
        headers: { apikey: method === 'DELETE' ? admin : key, 'Content-Type': 'application/json',
          ...(bearer && { Authorization: bearer }) },
        body: JSON.stringify(body),
      })
      if (response.status === 400 && (path === '/otp' || path === '/token?grant_type=password')) {
        const error = await response.json().catch(() => null)
        if (error?.error_code === 'captcha_failed') throw new CaptchaFailed()
      }
      return response
    }
    let user
    const identity = await authentication(url, key, send, {
      emailSync: true,
      deletion: action === 'delete',
      onUser: profile => { user = profile },
    })(request)
    if (!user.email || typeof value !== 'string') return reply(403)
    const query = async sql => {
      const db = await connect()
      try {
        return (await db.query(sql, [identity.session_id, identity.sub])).rowCount === 1
      } finally {
        await db.end()
      }
    }
    if (!await query('select 1 from auth.sessions where id=$1 and user_id=$2 and (not_after is null or not_after > now())')) return reply(403)
    const email = user.email
    const verify = async (path, body) => {
      const res = await auth(path, body)
      if (!res.ok) return res.status
      const session = await res.json()
      if (!session.access_token || session.user?.id !== identity.sub) return 403
      const closed = await auth('/logout?scope=local', undefined, 'Bearer ' + session.access_token)
      return closed.ok ? 200 : 503
    }
    if (action === 'delete' && value) {
      if (typeof admin !== 'string' || !admin.startsWith('sb_secret_')) return reply(503)
      const status = await verify('/token?grant_type=password', { email, password: value, ...security })
      if (status !== 200) return reply(status === 429 || status >= 500 ? status : 403, 'invalid_credentials')
      const deleted = await auth('/admin/users/' + identity.sub, undefined, undefined, 'DELETE')
      return reply(deleted.ok ? 200 : 503)
    }
    if (identity.aal !== 'aal1') return reply(403)
    if (action === 'send') {
      const res = await auth('/otp', { email, create_user: false, ...security })
      return reply(res.ok ? 200 : res.status)
    }
    if (action === 'status') return reply(await query(
      'select 1 from clave_internal.email_sync where session_id=$1 and owner_id=$2') ? 200 : 403)
    if (action !== 'verify' || !/^[0-9]{6}$/.test(value)) return reply(400)
    const status = await verify('/verify', { email, token: value, type: 'email' })
    if (status !== 200) return reply(status === 429 || status >= 500 ? status : 403, 'invalid_code')
    return reply(await query(`insert into clave_internal.email_sync(session_id,owner_id)
      select id,user_id from auth.sessions where id=$1 and user_id=$2
      and not exists (select from auth.mfa_factors where user_id=$2 and status='verified')
      on conflict(session_id) do update set verified_at=now(), used=false`) ? 200 : 403)
  } catch (error) {
    if (error instanceof CaptchaFailed) return reply(400, 'captcha_failed')
    return reply(403)
  }
}

class CaptchaFailed extends Error {}
