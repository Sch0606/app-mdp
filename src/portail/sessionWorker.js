// Worker Cloudflare du portail. Seul Supabase Auth reçoit les mots de passe et les codes.
const origin = 'https://portail.clave.fr'
const project = 'https://bpedafhgfqaqunldmoxi.supabase.co'
const cookie = '__Host-clave-session'
const lifetime = 30 * 24 * 60 * 60
const valid = value => typeof value === 'string' && /^[A-Za-z0-9._~+/:=-]{8,3000}$/.test(value)

async function readAction(request) {
  const maxBytes = 4096
  if (!request.body) return null
  if (Number(request.headers.get('Content-Length')) > maxBytes) return false
  const buffer = new Uint8Array(maxBytes)
  let length = 0
  for await (const chunk of request.body) {
    if (chunk.length > maxBytes - length) return false
    buffer.set(chunk, length)
    length += chunk.length
  }
  return JSON.parse(new TextDecoder().decode(buffer.subarray(0, length)))
}

function reply(status, body = {}, token) {
  const headers = new Headers({
    'Cache-Control': 'private, no-store',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  })
  if (token !== undefined) {
    headers.set('Set-Cookie', `${cookie}=${token}; Path=/; Max-Age=${token ? lifetime : 0}; HttpOnly; Secure; SameSite=Strict`)
  }
  return Response.json(body, { status, headers })
}

// Le jeton d’accès vient exclusivement de la réponse HTTPS de Supabase à notre
// renouvellement. Ne jamais accepter de JWT ni de niveau de vérification du navigateur.
function claims(access) {
  const payload = access.split('.')[1].replaceAll('-', '+').replaceAll('_', '/')
  const bytes = Uint8Array.from(atob(payload), c => c.charCodeAt(0))
  return JSON.parse(new TextDecoder().decode(bytes))
}

export async function sessionResponse(request, key, send = fetch) {
  if (request.url !== origin + '/session') return reply(404)
  if (request.method !== 'POST' || request.headers.get('Origin') !== origin ||
      request.headers.get('Content-Type') !== 'application/json' ||
      request.headers.get('X-Clave-Session') !== '1') return reply(403)
  const body = await readAction(request).catch(() => null)
  if (body === false) return reply(413)
  const action = body?.action
  if (!['connecter', 'reprendre', 'fermer'].includes(action)) return reply(400)
  const signingIn = action === 'connecter'
  const signingOut = action === 'fermer'
  const saved = (request.headers.get('Cookie') || '').split(/;\s*/)
    .find(part => part.startsWith(cookie + '='))?.slice(cookie.length + 1)
  const token = signingIn ? body.refresh : saved
  if (!valid(token)) {
    if (signingIn) return reply(400)
    return reply(200, { account: null }, saved || signingOut ? '' : undefined)
  }
  const failed = () => signingOut ? reply(200, { account: null, revoked: false }, '') : reply(503)
  const denied = () => reply(200, { account: null }, signingIn ? undefined : '')
  if (!/^sb_publishable_[A-Za-z0-9_-]{16,128}$/.test(key || '')) return failed()

  const call = (path, access, json, timeout = 10000) => send(project + path, {
    // Avec la date de compatibilité du Worker, « manual » bloque tout suivi.
    // Les réponses 3xx échouent aux contrôles de réponse ci-dessous.
    method: json ? 'POST' : 'GET', redirect: 'manual', signal: AbortSignal.timeout(timeout),
    headers: {
      apikey: key, 'Content-Type': 'application/json',
      ...(access && { Authorization: 'Bearer ' + access }),
    },
    body: json && JSON.stringify(json),
  })
  try {
    const response = await call('/auth/v1/token?grant_type=refresh_token', null, { refresh_token: token })
    if (!response.ok) {
      if ([400, 401, 403].includes(response.status)) return denied()
      return failed()
    }
    const session = await response.json()
    const access = session.access_token
    if (!access || !valid(session.refresh_token)) return failed()
    if (signingOut) {
      const logout = await call('/auth/v1/logout?scope=local', access, {})
      return reply(200, { account: null, revoked: logout.ok }, '')
    }
    const identity = await call('/auth/v1/user', access)
    if (identity.status === 401 || identity.status === 403) return denied()
    if (!identity.ok) return failed()
    const user = await identity.json()
    const { aal, sub, amr } = claims(access)
    const factors = (user.factors || []).filter(factor => factor.status === 'verified')
      .map((factor, id) => ({ id, name: factor.friendly_name || 'Application ' + (id + 1) }))
    if (!user.id || sub !== user.id || !user.email || !user.email_confirmed_at || user.is_anonymous ||
        !['aal1', 'aal2'].includes(aal) || (factors.length && aal !== 'aal2') ||
        amr?.some(entry => entry.method === 'recovery')) return denied()
    // Lecture facultative de la miniature avec les seuls droits de la session.
    const photo = await call('/rest/v1/rpc/clave_profile_photo', access, { p_action: 'lire' }, 3000)
      .then(result => result.ok ? result.json() : null)
      .then(result => result?.photo)
      .catch(() => null)
    const thumbnail = typeof photo === 'string' && photo.length <= 400000 &&
      /^data:image\/(?:png|webp);base64,[A-Za-z0-9+/]+=*$/.test(photo) ? photo : ''
    return reply(200, { account: { email: user.email, factors, photo: thumbnail } }, session.refresh_token)
  } catch {
    return failed()
  }
}

export default {
  fetch(request, env) {
    return sessionResponse(request, env.CLAVE_SUPABASE_PUBLISHABLE_KEY)
  },
}
