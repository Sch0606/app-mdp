import { useState } from 'react'
import { CloudPasswordField } from './CloudPasswordField.jsx'

export function DeleteCloudAccount({ email, invoke, disabled, onDeleted }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (!email) return null
  if (!open) return (
    <button type="button" className="text-button delete-cloud" disabled={disabled}
      onClick={() => setOpen(true)}>Supprimer ce compte</button>
  )

  async function submit(event) {
    event.preventDefault()
    const field = event.currentTarget.elements.deletePassword
    if (busy || disabled || !field.value) return
    const motDePasseCloud = field.value
    field.value = ''
    setBusy(true)
    setError('')
    try {
      const result = await invoke('supprimer_compte_cloud', { email, motDePasseCloud })
      if (result !== 'deconnecte' && result !== 'effacement_incomplet') {
        setError('Suppression non confirmée. Vérifiez votre connexion.')
        return
      }
      onDeleted?.(result)
      setOpen(false)
    } catch (reason) {
      setError(typeof reason === 'string' ? reason : 'Suppression impossible. Vérifiez votre mot de passe Cloud.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="auth-form delete-cloud-form" onSubmit={submit}>
      <h3>Supprimer ce compte ?</h3>
      <p>Le compte {email} et son coffre en ligne seront définitivement supprimés. Les copies locales resteront sur vos appareils.</p>
      <CloudPasswordField name="deletePassword" label="Mot de passe Cloud" busy={busy || disabled} onError={setError} focus />
      {error && <p role="alert" className="auth-error">{error}</p>}
      <div className="settings-actions">
        <button type="button" className="secondary-button" disabled={busy} onClick={() => { setOpen(false); setError('') }}>Annuler</button>
        <button type="submit" className="secondary-button delete-cloud" disabled={busy || disabled}>
          {busy ? 'Suppression…' : 'Supprimer définitivement'}
        </button>
      </div>
    </form>
  )
}
