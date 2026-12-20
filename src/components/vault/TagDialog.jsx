import { useState } from 'react'
import { useTagColor } from '../../hooks/useTagColor.js'
import { MAX_TAG_LENGTH, normalizeTags } from '../../lib/security.js'
import { Dialog } from '../overlays/Dialog.jsx'
import { TagChip } from './TagChip.jsx'
import { TagColorPicker } from './TagColorPicker.jsx'

export function TagDialog({ mode, tag, tags, onAction, onClose, onSaved }) {
  const [value, setValue] = useState(tag || '')
  const savedColor = useTagColor(tag)
  const [color, setColor] = useState(savedColor)
  const [busy, setBusy] = useState(false)
  const creating = mode === 'create'
  const removing = mode === 'remove'
  const [name] = normalizeTags([value])
  const count = tags.get(tag) || 0
  const invalid = /[,;]/.test(value)
  const duplicate = creating && tags.has(name)
  const renamed = name !== tag
  const valid = removing || (name && (renamed || color !== savedColor) && !duplicate && !invalid)
  const merging = mode === 'edit' && valid && renamed && tags.has(name)

  const title = creating ? 'Créer une étiquette' : removing ? 'Supprimer l’étiquette ?' : 'Modifier l’étiquette'
  const submitLabel = creating ? 'Créer' : removing ? 'Supprimer' : merging ? 'Fusionner' : renamed ? 'Renommer' : 'Enregistrer'
  let description = `La modification s’appliquera à ${count} accès portant l’étiquette #${tag}.`
  if (creating) description = 'Vous pourrez la sélectionner lors de la création ou de la modification d’un accès.'
  else if (!count) description = `Aucun accès ne porte l’étiquette #${tag}.`
  else if (removing) description = `L’étiquette #${tag} sera retirée de ${count} accès. Ces accès seront conservés.`

  let hint = name ? <TagChip tag={name} color={color} /> : `${MAX_TAG_LENGTH} caractères maximum.`
  if (invalid) hint = 'Choisissez un nom sans virgule ni point-virgule.'
  else if (duplicate) hint = 'Cette étiquette existe déjà.'
  else if (merging) hint = <>Les deux étiquettes seront regroupées sous <TagChip tag={name} /> en conservant sa couleur.</>

  async function confirm() {
    if (!valid || busy) return
    setBusy(true)
    try {
      const saved = creating
        ? await onAction('create-tag', { nom: name, couleur: color })
        : await onAction('change-tag', { etiquette: tag, nouveauNom: removing ? null : name, couleur: removing || merging ? null : color })
      if (saved) onSaved()
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open
      labelledBy="tag-task-title"
      title={title}
      description={description}
      onClose={onClose}
      dismissible={!busy}
      actions={<>
        <button type="button" className="secondary-button" disabled={busy} onClick={onClose}>Annuler</button>
        <button type="button" className={removing ? 'danger-button' : 'primary-button'} onClick={confirm} disabled={!valid || busy}>{submitLabel}</button>
      </>}
    >
      {!removing && <>
        <div className="dialog-field">
          <label htmlFor="tag-name"><span>Nom de l’étiquette</span></label>
          <input autoFocus id="tag-name" maxLength={MAX_TAG_LENGTH} value={value} disabled={busy}
            autoComplete="off" placeholder="Ex. Réseaux sociaux" aria-invalid={invalid || duplicate}
            aria-describedby="tag-name-hint" onChange={event => setValue(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) confirm() }} />
          <small id="tag-name-hint" aria-live="polite">{hint}</small>
        </div>
        {!merging && <TagColorPicker color={color} onChange={setColor} disabled={busy} />}
      </>}
    </Dialog>
  )
}
