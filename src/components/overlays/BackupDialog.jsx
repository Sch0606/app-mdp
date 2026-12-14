import { MIN_NEW_PASSWORD_LENGTH, validNewPassword } from '../../lib/security.js'
import { useEffect, useState } from 'react'
import { Dialog } from './Dialog.jsx'

export function BackupDialog({ state, onClose, onConfirm }) {
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const exportMode = state?.mode === 'export'

  const passwordValid = exportMode ? validNewPassword(password) : password.length > 0
  useEffect(() => setPassword(''), [state])

  async function confirm() {
    if (!passwordValid || busy) return
    setBusy(true)
    setPassword('')
    try {
      await onConfirm(password)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={Boolean(state)}
      title={exportMode ? 'Créer une sauvegarde' : 'Importer une sauvegarde'}
      labelledBy="backup-title"
      description={exportMode ? `Choisissez un mot de passe unique d’au moins ${MIN_NEW_PASSWORD_LENGTH} caractères. Il vous sera demandé pour restaurer la sauvegarde.` : 'Saisissez le mot de passe de cet export, distinct de la clé du kit. Après vérification, confirmez la fusion dans la fenêtre du système. Les accès existants sont conservés. Une ancienne copie peut réintroduire des accès supprimés.'}
      onClose={onClose}
      actions={<><button className="secondary-button" id="cancel-backup" type="button" onClick={onClose}>Annuler</button><button className="primary-button" id="confirm-backup" type="button" disabled={!passwordValid || busy} onClick={confirm}>{busy ? 'Traitement…' : exportMode ? 'Exporter' : 'Importer'}</button></>}
    >
      <label className="dialog-field"><span>Mot de passe de la sauvegarde</span><input id="backup-password" disabled={busy} type="password" value={password} onChange={(event) => setPassword(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') confirm() }} minLength={exportMode ? MIN_NEW_PASSWORD_LENGTH : 1} autoComplete={exportMode ? 'new-password' : 'current-password'} autoFocus /></label>
    </Dialog>
  )
}
