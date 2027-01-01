import { useLayoutEffect, useRef, useState } from 'react'
import { attachCaptcha } from '../lib/cloudCaptcha.js'

export function PortalCaptcha() {
  const [challenge, setChallenge] = useState(null)
  const frame = useRef(null)
  useLayoutEffect(() => attachCaptcha(setChallenge), [])
  useLayoutEffect(() => {
    if (!challenge) return
    function receive(event) {
      if (event.origin !== challenge.origin || event.source !== frame.current?.contentWindow
        || event.data?.type !== 'clave-turnstile') return
      challenge.complete(event.data.token)
    }
    window.addEventListener('message', receive)
    frame.current.scrollIntoView({ block: 'nearest' })
    return () => window.removeEventListener('message', receive)
  }, [challenge])

  if (!challenge) return null
  return (
    <section className="portal-captcha" aria-label="Vérification anti-robot">
      <p className="cloud-notice" role="status">Vérification anti-robot en cours…</p>
      <iframe ref={frame} title="Vérification Cloudflare Turnstile"
        src={challenge.origin + '/turnstile'} sandbox="allow-scripts allow-same-origin"
        referrerPolicy="no-referrer" />
      <button type="button" className="text-button" onClick={challenge.cancel}>Annuler la vérification</button>
    </section>
  )
}
