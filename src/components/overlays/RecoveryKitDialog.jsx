import { Copy, FileDown } from '../ui/icons.js'
import { useEffect, useState } from 'react'
import { downloadEmergencyKit, formatRecoveryKeyLines } from '../../lib/emergencyKit.js'
import { Dialog } from './Dialog.jsx'

export function RecoveryKitDialog({ kit, onCopy, onFeedback, onClose, onActivate }) {
  const pending = kit?.mode === 'pending'
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const [downloaded, setDownloaded] = useState(false)

  useEffect(() => {
    setSaved(false)
    setDownloaded(false)
  }, [kit])

  async function activate(event) {
    event.preventDefault()
    if (!saved || busy) return
    setBusy(true)
    try {
      await onActivate()
    } finally {
      setBusy(false)
    }
  }

  function download() {
    try {
      downloadEmergencyKit(kit.key)
      setDownloaded(true)
    } catch (_) {
      onFeedback('Le kit PDF n’a pas pu être créé. Recopiez la clé à la main.')
    }
  }

  return (
    <Dialog
      open={Boolean(kit)}
      title="Kit de secours"
      labelledBy="recovery-kit-title"
      description={kit?.mode === 'setup'
        ? 'Votre coffre est créé. Conservez cette clé : c’est le seul moyen de l’ouvrir si vous oubliez le mot de passe maître.'
        : 'PDF provisoire enregistré. L’ancien reste actif jusqu’à la confirmation native. Sélectionnez à nouveau le fichier original dans les cinq minutes suivant sa création. Clave vérifiera sa clé avant de vous proposer l’activation.'}
      dismissible={false}
      onClose={onClose}
      actions={pending ? <>
        <button className="secondary-button" id="cancel-recovery-kit" type="button" disabled={busy} onClick={onClose}>Annuler</button>
        <button className="primary-button" id="confirm-recovery-kit" form="verify-recovery-kit" type="submit" disabled={!saved || busy}>Vérifier le PDF et activer</button>
      </> : <button className="primary-button" id="confirm-recovery-kit" type="button" disabled={!saved} onClick={onClose}>Continuer</button>}
    >
      <div className="recovery-kit">
        {pending ? <>
          <strong id="pending-kit-id">Kit provisoire {kit.id}</strong>
          <p>Gardez les deux kits jusqu’à confirmation du numéro actif. La vérification ne garantit pas la conservation future du fichier.</p>
          <p>L’activation verrouille le coffre au format v5, désactive le déverrouillage rapide et impose de réassocier l’extension.</p>
        </> : <>
        <code id="recovery-key-value" aria-label="Clé de récupération">
          {formatRecoveryKeyLines(kit?.key || '').map((line) => <span key={line}>{line}</span>)}
        </code>
        <div className="settings-actions">
          <button className="primary-button" id="download-recovery-kit" type="button" onClick={download}><FileDown size={16} /> Télécharger le PDF</button>
          <button className="secondary-button" id="copy-recovery-key" type="button" onClick={() => onCopy(kit.key)}><Copy size={15} /> Copier</button>
        </div>
        <p className="recovery-kit-advice">
          {downloaded ? 'Imprimez le PDF puis supprimez-le de l’ordinateur. ' : ''}
          Ne rangez pas cette clé dans Clave : toute personne qui la possède peut ouvrir le coffre.
        </p>
        </>}
        {pending && <form id="verify-recovery-kit" onSubmit={activate} />}
        <label className="recovery-kit-confirm">
          <input id="recovery-kit-saved" type="checkbox" checked={saved} onChange={(event) => setSaved(event.target.checked)} />
          <span>{pending ? 'J’ai conservé le PDF et je souhaite vérifier son contenu.' : 'J’ai imprimé ou noté cette clé en lieu sûr.'}</span>
        </label>
      </div>
    </Dialog>
  )
}
