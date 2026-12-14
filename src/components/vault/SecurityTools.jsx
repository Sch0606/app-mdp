import { ShieldCheck } from '../ui/icons.js'
import { memo } from 'react'

export const SecurityTools = memo(function SecurityTools({ report, onOpen }) {
  const score = report?.score ?? '—'
  const alerts = report?.alerts ?? 0

  return (
    <button className="security-summary" type="button" onClick={onOpen} aria-label={`Santé du coffre, score ${score} sur 100`}>
      <span className="security-summary-icon"><ShieldCheck size={17} /></span>
      <span className="security-summary-copy">
        <strong>{score}/100</strong>
        <small>{report?.error ? 'Indisponible' : !report ? 'Analyse' : alerts ? `${alerts} alerte${alerts > 1 ? 's' : ''}` : 'Tout va bien'}</small>
      </span>
    </button>
  )
})
