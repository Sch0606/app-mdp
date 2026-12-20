import { useEffect, useRef, useState } from 'react'
import { AlertCircle, ChevronRight, KeyRound, LockKeyhole, RefreshCw, UserRound, X } from '../ui/icons.js'
import { errorMessage, tauri } from '../../lib/tauri.js'
import { pressHandlers } from '../../lib/autofillPress.js'
import { DesktopAutofillAccount } from './DesktopAutofillAccount.jsx'

// Fenêtre de suggestions du remplissage des applications de bureau (BETA).
// Rust la place sous le champ visé sans lui donner le focus : un clic sur un
// compte demande au système de remplir uniquement le champ sélectionné.
// Hauteurs fixes : elles suivent POPUP_HEADER / POPUP_ROW dans desktop_autofill/mod.rs.

function applyTheme() {
  document.documentElement.dataset.theme = localStorage.getItem('clave-dark-mode') === 'false' ? 'light' : 'dark'
}

export function DesktopAutofillPopup() {
  const [suggestion, setSuggestion] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(null)
  const current = useRef(null)
  const running = useRef(null)

  useEffect(() => {
    applyTheme()
    document.body.classList.add('desktop-autofill-body')
    let active = true
    let received = false
    const update = (value) => {
      if (!active || (value && current.current?.id === value.id)) return
      applyTheme()
      current.current = value
      running.current = null
      setBusy(false)
      setError('')
      setConfirming(null)
      setSuggestion(value)
    }

    // S’abonner avant la première lecture. Un événement reçu entre-temps
    // rend cette lecture obsolète, même si la fenêtre vient de se fermer.
    const unlisten = tauri.listen('suggestion-application', (event) => {
      received = true
      update(event.payload)
    })
    unlisten.then(async () => {
      if (!active || received) return
      const value = await tauri.invoke('suggestion_application')
      if (!received) update(value)
    }).catch(() => {})
    window.addEventListener('storage', applyTheme)
    return () => {
      active = false
      current.current = null
      running.current = null
      window.removeEventListener('storage', applyTheme)
      unlisten.then((stop) => stop()).catch(() => {})
    }
  }, [])

  if (!suggestion) return null

  const run = async (command, args = {}) => {
    if (current.current !== suggestion) return
    if (running.current && (command !== 'ignorer_application' || running.current.command === command)) return
    const request = { command }
    running.current = request
    setConfirming(null)
    setBusy(true)
    setError('')
    try {
      await tauri.invoke(command, { id: suggestion.id, ...args })
      if (running.current === request) {
        current.current = null
        setSuggestion(null)
      }
    } catch (failure) {
      if (running.current === request) setError(errorMessage(failure, 'Le champ n’a pas pu être rempli.'))
    } finally {
      if (running.current === request) {
        running.current = null
        setBusy(false)
      }
    }
  }

  const dismiss = () => run('ignorer_application')
  const password = suggestion.field === 'password'
  const FieldIcon = password ? KeyRound : UserRound
  const manual = suggestion.field === 'unverified'
  const field = manual ? 'Choix manuel' : password ? 'Mot de passe' : 'Identifiant'
  const OpenIcon = suggestion.locked ? LockKeyhole : UserRound

  return (
    <section className="desktop-autofill" aria-label={`Suggestions Clave pour ${suggestion.app}`} aria-busy={busy}
      onKeyDown={(event) => { if (event.key === 'Escape') dismiss() }}>
      <header className="desktop-autofill-header">
        <img src="/clave.svg" width="18" height="18" alt="" />
        <strong>Clave</strong>
        <span className="desktop-autofill-title" title={suggestion.app}>{suggestion.app}</span>
        <span className="desktop-autofill-field"><FieldIcon size={13} />{field}</span>
        <button className="icon-button" type="button" aria-label="Fermer les suggestions" {...pressHandlers(dismiss)}><X size={15} /></button>
      </header>
      {error ? (
        <div className="desktop-autofill-error">
          <AlertCircle size={18} />
          <p role="alert">{error}</p>
          <button type="button" className="icon-button" aria-label="Revoir les suggestions" title="Revoir les suggestions" {...pressHandlers(() => setError(''))}><RefreshCw size={16} /></button>
        </div>
      ) : suggestion.locked || suggestion.accounts.length === 0 ? (
        <button className="desktop-autofill-row" type="button" disabled={busy} {...pressHandlers(() => run('ouvrir_clave_depuis_application'))}>
          <span className="desktop-autofill-mark"><OpenIcon size={17} /></span>
          <span className="desktop-autofill-account">
            <strong>{suggestion.locked ? 'Clave est verrouillé' : 'Aucun accès associé'}</strong>
            <small>{suggestion.locked ? 'Ouvrir Clave pour le déverrouiller' : 'Ouvrir Clave pour ajouter un identifiant'}</small>
          </span>
          <ChevronRight size={16} />
        </button>
      ) : (
        <ul className="desktop-autofill-list" key={suggestion.id} aria-label={manual ? 'Choisir la valeur à remplir' : `Remplir le champ « ${field} »`}>
          {suggestion.accounts.map((account) => (
            <li key={`${account.category}-${account.index}`}>
              <DesktopAutofillAccount
                account={account}
                manual={manual}
                confirming={confirming === account}
                onConfirmChange={(open) => setConfirming(open ? account : null)}
                onFill={(choice) => run('remplir_application', {
                  category: account.category, index: account.index, ...(choice && { choice }),
                })}
                busy={busy}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
