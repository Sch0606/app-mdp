import { RefreshCw } from '../ui/icons.js'

const date = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short' })

function buttonLabel({ busy, error, complete, checked }) {
  if (busy) return 'Vérification…'
  if (error) return 'Réessayer'
  if (complete) return 'Tout revérifier'
  return checked ? 'Terminer la vérification' : 'Vérifier les fuites'
}

export function BreachCheck({ breach }) {
  if (!breach.hasPasswords) return <p className="health-empty">Aucun mot de passe à vérifier.</p>
  const { checked, missing, checkedAt, busy, error, cacheWriteFailed } = breach
  return (
    <div className="breach-check" id="breach-check" aria-live="polite">
      {checked > 0 ? (
        <p>{checked} mot{checked > 1 ? 's' : ''} de passe vérifié{checked > 1 ? 's' : ''} depuis le {date.format(checkedAt * 1000)}. Résultats valables 24 h.</p>
      ) : (
        <p>Seuls les cinq premiers caractères de chaque empreinte sont envoyés à Have I Been Pwned. Clave réutilise les résultats chiffrés sur cet appareil pendant 24 h.</p>
      )}
      {checked > 0 && missing > 0 && <p>Il reste {missing} mot{missing > 1 ? 's' : ''} de passe à vérifier.</p>}
      {error && <p role="alert">{error}</p>}
      {cacheWriteFailed && <p>Impossible d’enregistrer ces résultats sur cet appareil.</p>}
      <button className="secondary-button" id="check-breaches" type="button" disabled={busy} onClick={breach.check}>
        <RefreshCw size={15} className={busy ? 'spin' : ''} /> {buttonLabel(breach)}
      </button>
    </div>
  )
}
