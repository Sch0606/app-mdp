import { useEffect, useState } from 'react'
import { Eye, EyeOff, KeyRound } from '../ui/icons.js'

export function CloudPasswordField({ name = 'cloudPassword', id = name, label, busy, onError, focus, describedBy, placeholder }) {
  const [visible, setVisible] = useState(false)
  const [caps, setCaps] = useState(false)

  // La valeur reste dans le champ et ne passe jamais dans l’état du composant.
  useEffect(() => {
    if (!visible) return
    const hide = () => setVisible(false)
    if (busy) return hide()
    const timer = setTimeout(hide, 10000)
    window.addEventListener('blur', hide)
    document.addEventListener('visibilitychange', hide)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('blur', hide)
      document.removeEventListener('visibilitychange', hide)
    }
  }, [visible, busy])

  function checkCaps(event) {
    setCaps(event.getModifierState('CapsLock'))
  }

  return (
    <>
      <label htmlFor={id}>{label}</label>
      <div className="input-with-action">
        <KeyRound size={18} aria-hidden="true" />
        <input id={id} type={visible && !busy ? 'text' : 'password'} name={name} required disabled={busy}
          autoComplete="off" autoFocus={focus} autoCapitalize="none" spellCheck="false" autoCorrect="off"
          placeholder={placeholder} aria-describedby={describedBy}
          onKeyDown={checkCaps} onKeyUp={checkCaps} onBlur={() => setCaps(false)}
          onChange={() => onError('')}
          onPaste={event => {
            if (/[\r\n]/.test(event.clipboardData.getData('text/plain'))) {
              event.preventDefault()
              event.currentTarget.value = ''
              onError('Le texte collé contient un saut de ligne. Vérifiez le mot de passe Cloud.')
            }
          }} />
        <button className="icon-button password-eye-button" type="button" disabled={busy}
          aria-label={visible ? 'Masquer le mot de passe' : 'Afficher le mot de passe'}
          aria-controls={id} onClick={() => setVisible(value => !value)}>
          {visible ? <EyeOff /> : <Eye />}
        </button>
      </div>
      {caps && <p className="cloud-notice portal-caps" role="status">Le verrouillage des majuscules est activé.</p>}
    </>
  )
}
