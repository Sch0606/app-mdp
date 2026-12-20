import { History, RotateCcw, Trash2, XCircle } from '../ui/icons.js'
import { HoldToConfirm } from '../ui/index.js'

const dateFormatter = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium', timeStyle: 'short' })

function formatDate(timestamp) {
  if (!timestamp) return 'Date inconnue'
  return dateFormatter.format(new Date(timestamp * 1000))
}

export function ActivityList({ mode, items = [], onAction }) {
  if (items === null) {
    return (
      <div id="liste-mdp" className="empty-vault" role="status" aria-busy="true">
        <p>{mode === 'history' ? 'Chargement de l’historique…' : 'Chargement de la corbeille…'}</p>
      </div>
    )
  }
  if (!items.length) {
    return (
      <div id="liste-mdp" className="entry-list">
        <div className="empty-vault">
          <span>{mode === 'history' ? <History size={25} /> : <Trash2 size={25} />}</span>
          <h3>{mode === 'history' ? 'Aucun historique' : 'Corbeille vide'}</h3>
          <p>{mode === 'history' ? 'Les anciennes versions de vos accès apparaîtront ici.' : 'Les accès supprimés restent récupérables pendant 30 jours.'}</p>
        </div>
      </div>
    )
  }

  return (
    <div id="liste-mdp" className="entry-list activity-list">
      {items.map((record, index) => ({ record, index })).reverse().map(({ record, index }) => {
        const entry = record.entry || record
        return (
          <article className="activity-row" key={`${record.timestamp}-${index}`}>
            <span className="entry-avatar">{entry.plateforme?.slice(0, 2).toUpperCase() || '—'}</span>
            <div><strong>{entry.plateforme || 'Accès sans nom'}</strong><span>{record.categorie} · {formatDate(record.timestamp)}</span></div>
            {mode === 'history' ? (
              <button className="secondary-button restore-history" data-index={index} type="button" aria-label="Restaurer la version" onClick={() => onAction('restore-history', index)}><RotateCcw size={15} /> Restaurer</button>
            ) : (
              <div className="activity-actions">
                <button className="secondary-button restore-entry" data-index={index} type="button" aria-label="Restaurer l’accès" onClick={() => onAction('restore-trash', index)}><RotateCcw size={15} /> Restaurer</button>
                <HoldToConfirm className="delete-trash" ariaLabel="Supprimer définitivement" icon={<XCircle size={15} />} doneLabel="Supprimé" onConfirm={() => onAction('delete-trash', index)}>Supprimer</HoldToConfirm>
              </div>
            )}
          </article>
        )
      })}
      {mode === 'trash' && (
        <div className="empty-trash-row">
          <small>Maintenez le bouton pour confirmer : les accès effacés ne pourront plus être récupérés.</small>
          <HoldToConfirm id="empty-trash" className="empty-trash-button" icon={<Trash2 size={15} />} doneLabel="Corbeille vidée" holdTime={1600} onConfirm={() => onAction('empty-trash')}>Vider la corbeille</HoldToConfirm>
        </div>
      )}
    </div>
  )
}
