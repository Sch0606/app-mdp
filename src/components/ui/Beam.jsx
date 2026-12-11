import { BorderBeam } from 'border-beam'
import { useReducedMotion } from 'motion/react'
import { useThemeMode } from '../../hooks/useThemeMode.js'

// Faisceau lumineux qui parcourt le bord d'un panneau (Border beam, libraries.dev).
// Clave ne l'allume que pendant une vérification : c'est un signal d'activité, pas un décor.
export function Beam({ active, children, size = 'md', className = '' }) {
  const theme = useThemeMode()
  const reduced = useReducedMotion()
  return (
    <BorderBeam
      className={`clave-beam ${className}`.trim()}
      size={size}
      colorVariant="forest"
      theme={theme}
      active={Boolean(active) && !reduced}
      strength={theme === 'light' ? 0.7 : 0.85}
    >
      {children}
    </BorderBeam>
  )
}
