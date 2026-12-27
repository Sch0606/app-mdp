import { KeyRound } from '../ui/icons.js'

export function CloudPasswordField({ name = 'cloudPassword', label, busy, onError, focus }) {
  return (
    <>
      <label htmlFor={name}>{label}</label>
      <div className="input-with-action">
        <KeyRound size={18} aria-hidden="true" />
        <input id={name} type="password" name={name} required disabled={busy}
          autoComplete="off" autoFocus={focus}
          onPaste={event => {
            if (/[\r\n]/.test(event.clipboardData.getData('text/plain'))) {
              event.preventDefault()
              event.currentTarget.value = ''
              onError('Le texte collé contient un saut de ligne. Vérifiez le mot de passe Cloud.')
            }
          }} />
      </div>
    </>
  )
}
