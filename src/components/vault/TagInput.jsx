import { useRef } from 'react'
import { Hash, Plus, X } from '../ui/icons.js'
import { MAX_TAGS, normalizeTags, normalizeText } from '../../lib/security.js'
import { TagChip } from './TagChip.jsx'

export function TagInput({ tags, knownTags, draft, onDraft, onChange }) {
  const input = useRef(null)
  const full = tags.length >= MAX_TAGS
  const pending = normalizeTags(draft.split(/[,;]/))
  const needle = normalizeText(pending.at(-1))
  const suggestions = knownTags.filter(tag => !tags.includes(tag) && normalizeText(tag).includes(needle))

  function add(values) {
    onChange(normalizeTags([...tags, ...values]))
    onDraft('')
  }

  function remove(tag) {
    onChange(tags.filter(value => value !== tag))
    input.current?.focus()
  }

  function onKeyDown(event) {
    if (event.nativeEvent.isComposing) return
    if (['Enter', ',', ';'].includes(event.key)) {
      event.preventDefault()
      add(pending)
    } else if (event.key === 'Backspace' && !draft && tags.length) {
      event.preventDefault()
      remove(tags.at(-1))
    } else if (event.key === 'Escape' && draft) {
      event.stopPropagation()
      onDraft('')
    }
  }

  return (
    <div className="tag-field" onBlur={event => {
      if (draft && !event.currentTarget.contains(event.relatedTarget)) add(pending)
    }}>
      <label htmlFor="entry-tags">Étiquettes <small aria-live="polite">{tags.length}/{MAX_TAGS}</small></label>
      <div className="tag-input">
        <Hash size={15} />
        {tags.map(tag => (
          <TagChip className="tag-chip" key={tag} tag={tag} title={`#${tag}`}>
            <button type="button" onClick={() => remove(tag)} aria-label={`Retirer l’étiquette ${tag}`}><X size={12} /></button>
          </TagChip>
        ))}
        <input ref={input} id="entry-tags" value={draft} onChange={event => onDraft(event.target.value)} onKeyDown={onKeyDown}
          placeholder={full ? 'Limite atteinte' : 'Rechercher ou créer'} readOnly={full} autoComplete="off" spellCheck={false} aria-describedby="tag-hint" />
        {draft && <button type="button" className="icon-button" disabled={!pending.length} aria-label="Ajouter les étiquettes" onClick={() => { add(pending); input.current?.focus() }}><Plus size={16} /></button>}
      </div>
      <small id="tag-hint">{full ? 'Retirez une étiquette pour en ajouter une autre.' : 'Choisissez des étiquettes ou validez un nouveau nom avec Entrée.'}</small>
      {suggestions.length > 0 && (
        <div className="tag-suggestions" role="group" aria-label="Étiquettes existantes">
          {suggestions.map(tag => (
            <TagChip key={tag} tag={tag} as="button" type="button" disabled={full} title={`#${tag}`}
              aria-label={`Ajouter l’étiquette ${tag}`} onMouseDown={event => event.preventDefault()}
              onClick={() => { add([...pending.slice(0, -1), tag]); input.current?.focus() }}>
              <Plus size={13} />
            </TagChip>
          ))}
        </div>
      )}
    </div>
  )
}
