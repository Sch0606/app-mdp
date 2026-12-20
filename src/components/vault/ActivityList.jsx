import { History, RotateCcw, Trash2 } from '../ui/icons.js'
import { HoldToConfirm } from '../ui/index.js'
import { TrashRow } from './TrashRow.jsx'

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
          <p>{mode === 'history' ? 'Les anciennes versions de vos accès apparaîtront ici.' : 'Les catégories et les accès supprimés restent récupérables pendant 30 jours.'}</p>
        </div>
      </div>
    )
  }

  return (
    <div id="liste-mdp" className="entry-list activity-list">
      {items.map((record, index) => ({ record, index })).reverse().map(({ record, index }) => {
        if (mode === 'trash') {
          return <TrashRow key={record.groupe || `${record.timestamp}-${record.index ?? index}`} record={record} date={formatDate(record.timestamp)} index={index} onAction={onAction} />
        }
        const entry = record.entry || record
        return (
          <article className="activity-row" key={`${record.timestamp}-${index}`}>
            <span className="entry-avatar">{entry.plateforme?.slice(0, 2).toUpperCase() || '—'}</span>
            <div><strong>{entry.plateforme || 'Accès sans nom'}</strong><span>{record.categorie} · {formatDate(record.timestamp)}</span></div>
            <button className="secondary-button restore-history" data-index={index} type="button" aria-label="Restaurer la version" onClick={() => onAction('restore-history', index)}><RotateCcw size={15} /> Restaurer</button>
          </article>
        )
      })}
      {mode === 'trash' && (
        <div className="empty-trash-row">
          <small>Maintenez le bouton pour effacer définitivement les catégories et les accès.</small>
          <HoldToConfirm id="empty-trash" className="empty-trash-button" icon={<Trash2 size={15} />} doneLabel="Corbeille vidée" holdTime={1600} onConfirm={() => onAction('empty-trash')}>Vider la corbeille</HoldToConfirm>
        </div>
      )}
    </div>
  )
}
