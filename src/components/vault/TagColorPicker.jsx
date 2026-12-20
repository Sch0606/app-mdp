import { TAG_COLORS } from '../../lib/tags.js'
import { Check } from '../ui/icons.js'

export function TagColorPicker({ color, onChange, disabled }) {
  return (
    <fieldset className="tag-colors" disabled={disabled}>
      <legend>Couleur</legend>
      <div className="tag-color-options">
        <label className="tag-color-option">
          <input type="radio" name="tag-color" value="auto" checked={color === null} onChange={() => onChange(null)} />
          <span>Automatique</span>
        </label>
        <div className="tag-swatches">
          {TAG_COLORS.map(({ id, label }, index) => (
            <label key={id} className={`tag-color-option tag-tone-${index}`} title={label}>
              <input type="radio" name="tag-color" value={id} aria-label={label}
                checked={color === id} onChange={() => onChange(id)} />
              <span aria-hidden="true">{color === id && <Check size={16} />}</span>
            </label>
          ))}
        </div>
      </div>
    </fieldset>
  )
}
