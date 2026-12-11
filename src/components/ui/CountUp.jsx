import { useReducedMotion } from 'motion/react'
import CountUpBase from './reactbits/CountUp/CountUp.jsx'

// Nombre animé (CountUp, React Bits). Affiche la valeur finale d'emblée si les animations sont réduites.
export function CountUp({ to, duration = 1, className = '' }) {
  const reduced = useReducedMotion()
  if (reduced) return <span className={className}>{to}</span>
  return <CountUpBase to={to} from={0} duration={duration} className={className} trigger="load" />
}
