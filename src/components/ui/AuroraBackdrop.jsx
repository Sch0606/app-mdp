import { useReducedMotion } from 'motion/react'
import SoftAurora from './reactbits/SoftAurora/SoftAurora.jsx'
import { useThemeMode } from '../../hooks/useThemeMode.js'

// Fond de l'écran de verrouillage : SoftAurora (React Bits) dans les verts de Clave.
// Purement décoratif, sans interaction, et figé si l'utilisateur réduit les animations.
export function AuroraBackdrop() {
  const theme = useThemeMode()
  const reduced = useReducedMotion()
  const light = theme === 'light'
  return (
    <div className="aurora-backdrop" aria-hidden="true">
      <SoftAurora
        lightMode={light}
        color1={light ? '#cfe9df' : '#1e7c61'}
        color2={light ? '#8fd3bb' : '#74d8b6'}
        speed={reduced ? 0 : 0.35}
        brightness={light ? 1 : 0.9}
        bandHeight={0.55}
        bandSpread={1.35}
        tilt={-0.18}
        noiseAmplitude={0.8}
        spectrum={0}
        enableMouseInteraction={false}
        clickPulse={false}
        opacity={light ? 0.7 : 0.85}
      />
    </div>
  )
}
