import { tagTone } from '../../lib/tags.js'
import { useTagColor } from '../../hooks/useTagColor.js'

export function TagChip({ tag, color, as: Element = 'span', className = '', children, ...rest }) {
  const saved = useTagColor(tag)
  const tone = tagTone(tag, color === undefined ? saved : color)
  return (
    <Element className={`tag-chip-ui tag-tone-${tone} ${className}`.trim()} {...rest}>
      <i aria-hidden="true" />
      <span><b>#</b>{tag}</span>
      {children}
    </Element>
  )
}
