import { requestCaptcha } from './cloudCaptcha.js'
import { createWebAuth } from './cloudWebAuth.js'

// Seul le navigateur charge ce module. Le fragment est retiré avant le
// premier échange. Aucune adresse de serveur n’est acceptée dans le lien.
const expired = 'Ce lien a expiré. Rouvrez le portail depuis Clave.'
const publicOrigin = 'https://portail.clave.fr'
const unreachable = Symbol()
let endpoint
let ticket
let captchaPort
let demo
let standalone = false
let disconnected = false
let web
let onExpired

function expire() {
  ticket = null
  onExpired?.()
  throw expired
}

async function post(path, body) {
  if (!ticket) return expire()
  let response
  try {
    response = await fetch(endpoint + path, {
      method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error',
      referrerPolicy: 'no-referrer',
      headers: { 'Content-Type': 'application/json', 'X-Clave-Portail': ticket },
      body: JSON.stringify(body),
    })
  } catch {
    // Uniquement avant la saisie. Ne jamais rejouer une commande du bureau
    // sur le site, ni remplacer une session déjà ouverte ou un ticket refusé.
    if (path === 'ouvrir' && location.origin === publicOrigin) return unreachable
    return expire()
  }
  if (!response.ok) return expire()
  const result = await response.json().catch(() => expire())
  if (typeof result?.error === 'string') throw result.error
  return result
}

export const portal = {
  get isDemo() { return Boolean(demo) },
  get standalone() { return standalone },
  get direct() { return Boolean(web) },
  get desktopUnavailable() { return disconnected },
  get webProfile() { return web?.profile },
  onWebChange(update) { return web?.subscribe(update) },
  closeWeb() { web?.close() },
  async start(close) {
    onExpired = close
    const params = new URLSearchParams(location.hash.slice(1))
    history.replaceState(null, '', location.pathname)
    const port = params.get('port')
    const theme = params.get('theme')
    if (['light', 'dark'].includes(theme)) document.documentElement.dataset.theme = theme
    if (import.meta.env.DEV && params.has('demo')) {
      const { demoPortal } = await import('../dev/demoPortal.js')
      demo = demoPortal(params)
      return
    }
    ticket = params.get('ticket')
    if (location.origin === publicOrigin && !params.has('ticket') && !params.has('port')) {
      web = createWebAuth(import.meta.env.CLAVE_WEB_KEY)
      return
    }
    if (!/^[a-f0-9]{64}$/.test(ticket) || !/^\d{4,5}$/.test(port)
      || Number(port) < 1024 || Number(port) > 65535) return expire()
    endpoint = 'http://127.0.0.1:' + port + '/api/'
    if (location.origin !== publicOrigin && location.origin + '/api/' !== endpoint) return expire()
    const result = await post('ouvrir', {})
    if (result === unreachable) {
      ticket = null
      endpoint = null
      disconnected = true
      web = createWebAuth(import.meta.env.CLAVE_WEB_KEY)
      return
    }
    captchaPort = result?.turnstile === true ? port : null
    const session = captchaPort ? result.ticket : result
    if (!/^[a-f0-9]{64}$/.test(session) || session === ticket) return expire()
    ticket = session
    standalone = location.origin !== publicOrigin && params.get('inscription') === '1'
  },
  async invoke(command, args) {
    if (web) return web.invoke(command, args)
    if (demo) return demo(command, args)
    const requete = { command, ...args }
    const proof = requestCaptcha(command, captchaPort)
    return post('compte', proof ? { requete, captchaToken: await proof } : requete)
  },
  async back() {
    if (demo) return demo('retour')
    await post('retour', {})
    ticket = null
  },
}
