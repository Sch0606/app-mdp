import HoldButton from './reactbits/HoldButton/HoldButton.jsx'

// Action destructive irréversible : il faut maintenir le bouton (HoldButton, React Bits).
// Un simple clic n'efface rien, ce qui évite les suppressions définitives par erreur.
export function HoldToConfirm({ id, className = '', children, doneLabel, icon, ariaLabel, onConfirm, disabled = false, holdTime = 1200, size = 'sm' }) {
  const seconds = (holdTime / 1000).toLocaleString('fr-FR')
  return (
    <HoldButton
      id={id}
      className={`clave-hold ${className}`.trim()}
      ariaLabel={ariaLabel}
      hint={`Maintenez ${seconds} s pour confirmer. Cette action est définitive.`}
      icon={icon}
      doneLabel={doneLabel}
      holdTime={holdTime}
      size={size}
      radius={12}
      disabled={disabled}
      backgroundColor="var(--danger-soft)"
      textColor="var(--danger)"
      fillColor="var(--danger-solid)"
      fillTextColor="#ffffff"
      glow={false}
      onHold={onConfirm}
    >
      {children}
    </HoldButton>
  )
}
