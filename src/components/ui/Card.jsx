import SpotlightCard from './reactbits/SpotlightCard/SpotlightCard.jsx'

// Carte de Clave : SpotlightCard (React Bits), halo discret qui suit le pointeur.
// Surface, bordure et ombre viennent des jetons du thème actif.
export function Card({ children, className = '', style, ...rest }) {
  return (
    <SpotlightCard
      className={`clave-card ${className}`.trim()}
      intensity={0.1}
      spotlightSize={300}
      borderGlow={0.5}
      flare={false}
      spotlightColor="var(--spotlight)"
      style={{
        '--spotlight-card-surface': 'var(--surface)',
        '--spotlight-card-border': 'var(--border)',
        '--spotlight-card-shadow': 'var(--shadow-sm)',
        ...style,
      }}
      {...rest}
    >
      {children}
    </SpotlightCard>
  )
}
