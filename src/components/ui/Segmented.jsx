import RubberSegment from './reactbits/RubberSegment/RubberSegment.jsx'

// Contrôle segmenté de Clave : RubberSegment (React Bits). `semantics="tabs"` pour des onglets.
export function Segmented({ items, value, onChange, semantics = 'radio', size = 'md', className = '', itemClassName = '', ariaLabel, equalSlots = true }) {
  return (
    <RubberSegment
      items={items}
      value={value}
      onChange={onChange}
      semantics={semantics}
      size={size}
      equalSlots={equalSlots}
      className={`clave-segmented ${className}`.trim()}
      itemClassName={itemClassName}
      aria-label={ariaLabel}
      trackColor="var(--surface-2)"
      thumbColor="var(--segment-thumb)"
      textColor="var(--text-2)"
      activeTextColor="var(--text)"
      radius={12}
      inset={3}
      stretch={semantics === 'tabs' ? 0 : 60}
      squash={semantics === 'tabs' ? 0 : 2}
    />
  )
}
