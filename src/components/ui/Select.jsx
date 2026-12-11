import GlideSelect from './reactbits/GlideSelect/GlideSelect.jsx'

// Liste déroulante de Clave : GlideSelect (React Bits) aux couleurs du système.
export function Select({ options, value, onChange, ariaLabel, className = '', menuWidth = 200, align = 'right' }) {
  return (
    <GlideSelect
      options={options}
      value={value}
      onChange={onChange}
      ariaLabel={ariaLabel}
      showTags={false}
      className={`clave-select ${className}`.trim()}
      accentColor="var(--accent-text)"
      surfaceColor="var(--surface)"
      highlightColor="var(--surface-2)"
      textColor="var(--text)"
      radius={12}
      menuWidth={menuWidth}
      align={align}
    />
  )
}
