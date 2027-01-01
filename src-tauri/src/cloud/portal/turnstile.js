// Document autonome. Aucun identifiant Cloud, ticket du portail ou mot de passe.
(() => {
  const { site, parent } = document.body.dataset
  const nonce = location.hash.slice(1)
  history.replaceState(null, '', location.pathname)
  const status = document.querySelector('[role=status]')
  const widget = document.getElementById('widget')
  const failed = 'Vérification impossible. Revenez dans Clave et réessayez.'
  let done = false

  async function finish(token) {
    if (done) return
    done = true
    if (parent) {
      window.parent.postMessage({ type: 'clave-turnstile', token }, parent)
      return
    }
    widget.replaceChildren()
    try {
      const response = await fetch('/preuve', {
        method: 'POST', credentials: 'omit', redirect: 'error', cache: 'no-store',
        headers: { 'X-Clave-Defi': nonce }, body: token,
      })
      status.textContent = response.ok ? 'Vous pouvez fermer cet onglet et revenir dans Clave.' : failed
    } catch {
      status.textContent = failed
    }
  }

  if ((!parent && !/^[a-f0-9]{64}$/.test(nonce)) || Boolean(parent) !== (window.parent !== window)) {
    status.textContent = failed
    return
  }
  const script = document.createElement('script')
  script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
  script.onerror = () => finish('')
  script.onload = () => {
    try {
      window.turnstile.render(widget, {
        sitekey: site, language: 'fr', theme: 'auto',
        size: innerWidth < 300 ? 'compact' : 'normal',
        callback: finish, 'response-field': false,
        'error-callback': () => finish(''), 'expired-callback': () => finish(''),
        'timeout-callback': () => finish(''), 'unsupported-callback': () => finish(''),
      })
    } catch {
      finish('')
    }
  }
  document.head.append(script)
})()
