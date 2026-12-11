import { useEffect, useRef, useState } from 'react'
import { KeyRound, LockKeyhole, UserRound, X } from '../ui/icons.js'
import { errorMessage, tauri } from '../../lib/tauri.js'

// Fenêtre de suggestions du remplissage des applications de bureau (BETA).
// Rust la place sous le champ visé sans lui donner le focus : un clic sur un
// compte tape l’identifiant ou le mot de passe dans l’application.
// Hauteurs fixes : elles suivent POPUP_HEADER / POPUP_ROW dans desktop_autofill/mod.rs.

function applyTheme() {
  document.documentElement.dataset.theme = localStorage.getItem('clave-dark-mode') === 'false' ? 'light' : 'dark'
}

// La fenêtre ne prend jamais le focus : selon le système, le clic complet
// n’arrive pas toujours. L’action part donc dès l’appui du bouton principal ;
// `onClick` ne sert qu’au clavier (detail === 0).
function pressHandlers(action) {
  return {
    onPointerDown: (event) => {
      if (event.button !== 0) return
      event.preventDefault()
      action()
    },
    onClick: (event) => {
      if (event.detail === 0) action()
    },
  }
}

export function DesktopAutofillPopup() {
  const [suggestion, setSuggestion] = useState(null)
  const [error, setError] = useState('')
  const busy = useRef(false)

  useEffect(() => {
    applyTheme()
    document.body.classList.add('desktop-autofill-body')
    let active = true
    tauri.invoke('suggestion_application').then((value) => { if (active) setSuggestion(value) }).catch(() => {})
    const unlisten = tauri.listen('suggestion-application', (event) => {
      applyTheme()
      busy.current = false
      setError('')
      setSuggestion(event.payload)
    })
    // Le thème choisi dans la fenêtre principale s’applique aussitôt.
    window.addEventListener('storage', applyTheme)
    return () => {
      active = false
      window.removeEventListener('storage', applyTheme)
      unlisten.then((stop) => stop())
    }
  }, [])

  const run = async (command, args, fallback) => {
    if (busy.current) return
    busy.current = true
    setError('')
    try {
      await tauri.invoke(command, args)
    } catch (failure) {
      setError(errorMessage(failure, fallback))
    } finally {
      busy.current = false
    }
  }

  const fill = (account) => run('remplir_application', { category: account.category, index: account.index }, 'Le champ n’a pas pu être rempli.')

  if (!suggestion) return null
  const FieldIcon = suggestion.field === 'password' ? KeyRound : UserRound

  return (
    <section className="desktop-autofill" aria-label={`Suggestions Clave pour ${suggestion.app}`}>
      <header className="desktop-autofill-header">
        <span className="desktop-autofill-title"><strong>Clave</strong> · {suggestion.app}</span>
        <button className="icon-button" type="button" aria-label="Fermer les suggestions" {...pressHandlers(() => run('ignorer_application'))}><X size={14} /></button>
      </header>
      {error && <p className="desktop-autofill-error" role="alert">{error}</p>}
      {suggestion.locked ? (
        <button className="desktop-autofill-row" type="button" {...pressHandlers(() => run('ouvrir_clave_depuis_application'))}>
          <LockKeyhole size={16} />
          <span><strong>Clave est verrouillé</strong><small>Déverrouiller pour remplir ce champ</small></span>
        </button>
      ) : (
        <ul className="desktop-autofill-list">
          {suggestion.accounts.map((account) => (
            <li key={`${account.category}-${account.index}`}>
              <button className="desktop-autofill-row" type="button" {...pressHandlers(() => fill(account))}>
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
