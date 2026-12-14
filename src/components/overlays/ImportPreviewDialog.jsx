import { useState } from 'react'
import { Dialog } from './Dialog.jsx'

const empty = []

export function ImportPreviewDialog({ entries = empty, ignored, onClose, onConfirm }) {
  const [selected, setSelected] = useState(() => new Set(entries.keys()))
  const [busy, setBusy] = useState(false)

  function toggle(index) {
    setSelected(current => {
      const next = new Set(current)
      if (!next.delete(index)) next.add(index)
      return next
    })
  }

  async function confirm() {
    if (busy || !selected.size) return
    setBusy(true)
    try {
      await onConfirm(entries.filter((_, index) => selected.has(index)))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={entries.length > 0}
      title="Accès trouvés"
      labelledBy="import-preview-title"
      description={`Cochez les accès à importer. Les doublons sont ajoutés sans écraser les accès existants.${ignored ? ' Éléments écartés (vides, archivés ou non pris en charge) : ' + ignored + '.' : ''} Vérifiez le résultat avant de supprimer le fichier non protégé.`}
      onClose={onClose}
      actions={<><button className="secondary-button" id="cancel-import-preview" type="button" onClick={onClose}>Annuler</button><button className="primary-button" id="confirm-import-preview" type="button" disabled={busy || !selected.size} onClick={confirm}>Importer {selected.size} accès</button></>}
    >
      <div className="import-preview-list" id="import-preview-list">
        {entries.map((entry, index) => (
          <label className="import-preview-row" key={index}>
            <input type="checkbox" disabled={busy} checked={selected.has(index)} onChange={() => toggle(index)} />
            <span><strong>{entry.plateforme || 'Accès sans nom'}</strong><small>{[entry.email || 'Sans identifiant', entry.site].filter(Boolean).join(' · ')}</small></span>
            {entry.categorie && <em className="import-preview-category">{entry.categorie}</em>}
          </label>
        ))}
      </div>
    </Dialog>
  )
}
