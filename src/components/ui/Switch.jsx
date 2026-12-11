import SquishSwitch from './reactbits/SquishSwitch/SquishSwitch.jsx'

// Interrupteur de Clave : SquishSwitch (React Bits) aux dimensions et couleurs du système.
export function Switch({ id, checked, onChange, disabled = false, label, ariaLabel }) {
  return (
    <SquishSwitch
      id={id}
      className="clave-switch"
      checked={checked}
      onChange={onChange}
      disabled={disabled}
      ariaLabel={ariaLabel || label}
      width={42}
      height={26}
      radius={13}
      trackColor="var(--surface-3)"
      trackOnColor="var(--accent)"
      thumbColor="var(--switch-thumb)"
      thumbOnColor="#ffffff"
      hoverScale={1.02}
    />
  )
}
