import { useEffect, useState } from 'react'
import { Dialog } from './Dialog.jsx'

// Renouvellement du kit depuis les paramètres. Le premier kit est remis par WelcomeKit.
export function RecoveryKitDialog({ kit, onClose, onActivate }) {
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)

  useEffect(() => { setSaved(false) }, [kit])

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

  return (
    <Dialog
      open={Boolean(kit)}
      title="Kit de secours"
      labelledBy="recovery-kit-title"
      description="PDF provisoire enregistré dans Téléchargements. L’ancien reste actif jusqu’à l’activation. Laissez le fichier en place et activez le kit dans les cinq minutes. Clave vérifiera automatiquement le PDF."
      dismissible={false}
      onClose={onClose}
      actions={<>
        <button className="secondary-button" id="cancel-recovery-kit" type="button" disabled={busy} onClick={onClose}>Annuler</button>
        <button className="primary-button" id="confirm-recovery-kit" form="verify-recovery-kit" type="submit" disabled={!saved || busy}>Vérifier le PDF et activer</button>
      </>}
    >
      <div className="recovery-kit">
        <strong id="pending-kit-id">kit-de-secours-{kit?.id}.pdf</strong>
        <p>Gardez les deux kits jusqu’à confirmation du numéro actif. Rangez ensuite le nouveau kit en lieu sûr et retirez le PDF de Téléchargements.</p>
        <p>L’activation verrouille le coffre au format v5, désactive le déverrouillage rapide et impose de réassocier l’extension.</p>
        <form id="verify-recovery-kit" onSubmit={activate} />
        <label className="recovery-kit-confirm">
          <input id="recovery-kit-saved" type="checkbox" checked={saved} onChange={(event) => setSaved(event.target.checked)} />
          <span>J’ai conservé le PDF et je souhaite vérifier son contenu.</span>
        </label>
      </div>
    </Dialog>
  )
}
