import { useState } from 'react'

const date = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'long', timeZone: 'UTC' })
const messages = {
  restaure: 'Sauvegarde restaurée et synchronisée.',
  identique: 'Aucune valeur à restaurer sur ce coffre.',
  restaure_local: 'Restauration enregistrée sur cet ordinateur. Synchronisation en attente.',
  ancienne: 'Le coffre a changé. Synchronisez-le et actualisez les sauvegardes.',
  corrompu: 'Cette sauvegarde est illisible. Essayez une autre date.',
  serveur_ancien: 'Les sauvegardes nécessitent une mise à jour du serveur Clave Cloud.',
  session: 'Votre session a expiré. Reconnectez-vous à Clave Cloud.',
  acces: 'Cet ordinateur ne peut plus accéder aux sauvegardes.',
  suspendu: 'Reprenez la synchronisation pour consulter les sauvegardes.',
  hors_ligne: 'Vérifiez votre connexion, puis réessayez.',
}

export function CloudBackups({ report, run, busy }) {
  const [points, setPoints] = useState(null)
  const [chosen, setChosen] = useState(null)
  const [message, setMessage] = useState('')

  async function load(point) {
    setMessage('')
    setChosen(null)
    setPoints(null)
    const result = await run(point ? { restaurer_point: point } : 'sauvegardes')
    if (result?.etat === 'sauvegardes') setPoints(result.points)
    else setMessage(messages[result?.etat] || 'Accès indisponible. Vérifiez la validation en deux étapes et votre rôle d’administrateur.')
  }

  return (
    <section className="cloud-backups" aria-labelledby="copies-cloud">
      <h3 id="copies-cloud">Sauvegardes Cloud</h3>
      {!report.admin ? <p className="settings-copy">Consultez les sauvegardes depuis un ordinateur administrateur.</p>
        : report.validation_requise ? <p className="settings-copy">Activez la validation en deux étapes avec une application dans Sécurité du compte, puis reconnectez-vous pour consulter les sauvegardes.</p>
          : report.suspendu ? <p className="settings-copy">{messages.suspendu}</p> : <>
        <p className="settings-copy">Vous pouvez consulter jusqu’à sept copies quotidiennes. Seules celles protégées par la clé actuelle sont accessibles. Les dates sont en UTC.</p>
        <button type="button" className="secondary-button" disabled={busy} onClick={() => load()}>
          {points ? 'Actualiser les sauvegardes' : 'Voir les sauvegardes'}
        </button>
        {points?.length === 0 && <p role="status">Aucune copie disponible pour le moment.</p>}
        {points?.map(point => (
          <div className="cloud-backup-row" key={point.day_utc}>
            <strong>{date.format(new Date(point.day_utc))}</strong>
            {chosen !== point && <button className="text-button" type="button" disabled={busy}
              onClick={() => setChosen(point)}>Restaurer</button>}
            {chosen === point && <div>
              <p className="settings-copy">Les mots de passe, notes et codes de validation encore présents retrouveront leurs anciennes valeurs. Les accès dont le site, la plateforme ou l’adresse e-mail a changé seront ignorés. Les suppressions seront conservées. Les changements seront synchronisés sur vos autres ordinateurs.</p>
              <div className="settings-actions">
                <button className="primary-button" type="button" disabled={busy} onClick={() => load(point)}>Confirmer la restauration</button>
                <button className="secondary-button" type="button" onClick={() => setChosen(null)}>Annuler</button>
              </div>
            </div>}
          </div>
        ))}
        {message && <p className="settings-copy" role="status">{message}</p>}
      </>}
    </section>
  )
}
