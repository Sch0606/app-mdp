import { useEffect, useState } from 'react'
import { KeyRound, LockKeyhole, UserRound, X } from '../ui/icons.js'
import { errorMessage, tauri } from '../../lib/tauri.js'

// Fenêtre de suggestions du remplissage des applications de bureau (BETA).
// Rust la place sous le champ visé sans lui donner le focus : un clic sur un
// compte tape l’identifiant ou le mot de passe dans l’application.
// Hauteurs fixes : elles suivent POPUP_HEADER / POPUP_ROW dans desktop_autofill.rs.
export function DesktopAutofillPopup() {
  const [suggestion, setSuggestion] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    document.documentElement.dataset.theme = localStorage.getItem('clave-dark-mode') === 'false' ? 'light' : 'dark'
    document.body.classList.add('desktop-autofill-body')
    let active = true
    tauri.invoke('suggestion_application').then((value) => { if (active) setSuggestion(value) }).catch(() => {})
    const unlisten = tauri.listen('suggestion-application', (event) => {
      setError('')
      setSuggestion(event.payload)
    })
    return () => {
      active = false
      unlisten.then((stop) => stop())
    }
  }, [])

  const fill = async (account) => {
    setError('')
    try {
      await tauri.invoke('remplir_application', { category: account.category, index: account.index })
    } catch (failure) {
      setError(errorMessage(failure, 'Le champ n’a pas pu être rempli.'))
    }
  }

  if (!suggestion) return null
  const FieldIcon = suggestion.field === 'password' ? KeyRound : UserRound

  return (
    <section className="desktop-autofill" aria-label={`Suggestions Clave pour ${suggestion.app}`}>
      <header className="desktop-autofill-header">
        <span className="desktop-autofill-title"><strong>Clave</strong> · {suggestion.app}</span>
        <button className="icon-button" type="button" aria-label="Fermer les suggestions" onClick={() => tauri.invoke('ignorer_application')}><X size={14} /></button>
      </header>
      {error && <p className="desktop-autofill-error" role="alert">{error}</p>}
      {suggestion.locked ? (
        <button className="desktop-autofill-row" type="button" onClick={() => tauri.invoke('ouvrir_clave_depuis_application')}>
          <LockKeyhole size={16} />
          <span><strong>Clave est verrouillé</strong><small>Déverrouiller pour remplir ce champ</small></span>
        </button>
      ) : (
        <ul className="desktop-autofill-list">
          {suggestion.accounts.map((account) => (
            <li key={`${account.category}-${account.index}`}>
              <button className="desktop-autofill-row" type="button" onClick={() => fill(account)}>
                <FieldIcon size={16} />
                <span><strong>{account.label}</strong><small>{account.username || 'Sans identifiant'}</small></span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
