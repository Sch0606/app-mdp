import { tagTone } from '../../lib/tags.js'

// Étiquette colorée : pastille de teinte + nom. La teinte est dérivée du nom.
export function TagChip({ tag, as: Element = 'span', className = '', children, ...rest }) {
  return (
    <Element className={`tag-chip-ui tag-tone-${tagTone(tag)} ${className}`.trim()} {...rest}>
      <i aria-hidden="true" />
      <span><b>#</b>{tag}</span>
      {children}
    </Element>
  )
}
