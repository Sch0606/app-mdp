import { BorderBeam } from 'border-beam'
import { useReducedMotion } from 'motion/react'
import { useThemeMode } from '../../hooks/useThemeMode.js'

// Faisceau lumineux qui parcourt en continu le bord d'un panneau (Border beam,
// libraries.dev). Au repos il tourne lentement et discrètement ; pendant une
// vérification (`busy`) il s'intensifie et accélère. Coupé si les animations sont réduites.
export function Beam({ active = true, busy = false, children, size = 'md', className = '' }) {
  const theme = useThemeMode()
  const reduced = useReducedMotion()
  const light = theme === 'light'
  return (
    <BorderBeam
      className={`clave-beam ${className}`.trim()}
      size={size}
      colorVariant="forest"
      theme={theme}
      active={Boolean(active) && !reduced}
      duration={busy ? 1.6 : 6}
      strength={busy ? (light ? 0.85 : 1) : (light ? 0.45 : 0.55)}
      brightness={busy ? 1.5 : 1.2}
      // Le trait par défaut (26 % d'opacité) se perd sur un panneau vitré : on le renforce.
      style={{ '--beam-stroke-opacity': busy ? 3.4 : 2.4 }}
    >
      {children}
    </BorderBeam>
  )
}
