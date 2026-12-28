import { useState } from 'react'
import { unlockErrorMessage } from '../../lib/tauri.js'
import { Dialog } from './Dialog.jsx'

// Preuve d’identité demandée par l’extension quand le déverrouillage rapide n’est pas
// utilisable. Le mot de passe maître ne se saisit jamais dans le navigateur.
export function ExtensionCheckDialog({ request, onConfirm, onClose }) {
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function confirm() {
    if (!password || busy) return
    setBusy(true)
    setError('')
    setPassword('')
    try {
      await onConfirm(password)
    } catch (cause) {
      setError(unlockErrorMessage(cause, 'Vérification impossible. Réessayez.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={Boolean(request)}
      title="Confirmer votre identité"
      labelledBy="extension-check-title"
      description={`L’extension Clave demande l’accès à un compte pour ${request?.site || 'ce site'}. Si vous n’êtes pas à l’origine de cette demande, annulez.`}
      onClose={onClose}
      actions={<><button className="secondary-button" id="cancel-extension-check" type="button" onClick={onClose}>Annuler</button><button className="primary-button" id="confirm-extension-check" type="button" disabled={!password || busy} onClick={confirm}>{busy ? 'Vérification…' : 'Confirmer'}</button></>}
    >
      <label className="dialog-field"><span>Mot de passe maître</span><input id="extension-check-password" type="password" autoComplete="current-password" readOnly={busy} value={password} onChange={(event) => setPassword(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') confirm() }} autoFocus /></label>
      {error && <p className="auth-error" role="alert">{error}</p>}
    </Dialog>
  )
}
