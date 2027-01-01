import { useEffect, useRef, useState } from 'react'
import { portal } from '../../lib/cloudPortal.js'
import { normalizeTotpSecret } from '../../lib/security.js'
import { Check, Copy, Eye, EyeOff } from '../ui/icons.js'

export function CloudSetupKey({ busy }) {
  const [shown, setShown] = useState(null)
  const [pending, setPending] = useState(false)
  const [feedback, setFeedback] = useState('')
  const request = useRef(0)
  const field = useRef(null)
  const disabled = busy || pending

  function hide() {
    request.current++
    setPending(false)
    setShown(null)
    setFeedback('')
  }

  useEffect(() => {
    if (busy) return hide()
    window.addEventListener('blur', hide)
    document.addEventListener('visibilitychange', hide)
    return () => {
      request.current++
      window.removeEventListener('blur', hide)
      document.removeEventListener('visibilitychange', hide)
    }
  }, [busy])

  useEffect(() => {
    if (!shown) return
    const timer = setTimeout(hide, 30_000)
    return () => clearTimeout(timer)
  }, [shown])

  useEffect(() => {
    if (feedback === 'manual' && field.current) {
      field.current.focus()
      field.current.select()
    }
    if (feedback !== 'copied') return
    const timer = setTimeout(() => setFeedback(''), 2500)
    return () => clearTimeout(timer)
  }, [feedback])

  async function access(action) {
    if (shown?.[action]) return hide()
    const id = ++request.current
    setPending(true)
    setFeedback('')
    try {
      // L’adresse ne quitte le processus Clave que sur demande explicite.
      let key = shown?.key
      if (!key || action === 'uri') {
        const uri = shown?.uri || (await portal.invoke('afficher_uri_cloud')).uri
        if (id !== request.current) return
        key = /^otpauth:\/\/totp\//i.test(uri) && normalizeTotpSecret(uri)
        if (!key || !/^[A-Z2-7]+$/.test(key)) {
          setFeedback('unavailable')
          return
        }
        if (action !== 'copy') {
          setShown(action === 'uri' ? { uri } : { key })
          return
        }
      }
      try {
        await navigator.clipboard.writeText(key)
        if (id === request.current) setFeedback('copied')
      } catch {
        if (id !== request.current) return
        setShown({ key })
        setFeedback('manual')
      }
    } catch {
      if (id === request.current) setFeedback('unavailable')
    } finally {
      if (id === request.current) setPending(false)
    }
  }

  return (
    <div className="cloud-setup-key">
      <strong>Clé de configuration</strong>
      <div className="cloud-setup-field">
        {shown?.key && !busy
          ? <textarea ref={field} aria-label="Clé de configuration" readOnly rows={2} dir="ltr"
              spellCheck="false" value={shown.key} onFocus={event => event.target.select()} />
          : <span aria-hidden="true">•••• •••• •••• ••••</span>}
        <button type="button" className="icon-button" disabled={disabled}
          aria-label={shown?.key ? 'Masquer la clé' : 'Afficher la clé'} onClick={() => access('key')}>
          {shown?.key ? <EyeOff /> : <Eye />}
        </button>
      </div>
      <button type="button" className="secondary-button" disabled={disabled} onClick={() => access('copy')}>
        {feedback === 'copied' ? <Check size={17} /> : <Copy size={17} />}
        <span aria-live="polite">{feedback === 'copied' ? 'Clé copiée' : 'Copier la clé'}</span>
      </button>
      {feedback === 'manual' && <p className="cloud-notice" role="status">Copie bloquée par le navigateur. Copiez manuellement la clé sélectionnée.</p>}
      {feedback === 'unavailable' && <p className="auth-error" role="alert">Clé indisponible. Réessayez ou scannez le code QR.</p>}
      <button type="button" className="text-button auth-link" disabled={disabled} onClick={() => access('uri')}>
        {shown?.uri ? 'Masquer l’adresse secrète' : 'Afficher l’adresse otpauth://'}
      </button>
      {shown?.uri && !busy && <textarea className="cloud-uri" aria-label="Adresse secrète" readOnly
        spellCheck="false" value={shown.uri} onFocus={event => event.target.select()} />}
      <small>Ne partagez jamais cette clé ni le code QR.</small>
    </div>
  )
}
