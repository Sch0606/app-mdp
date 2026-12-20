import { useState } from 'react'
import { ChevronRight, FolderKey, RotateCcw, XCircle } from '../ui/icons.js'
import { HoldToConfirm } from '../ui/index.js'

export function TrashRow({ record, date, index, onAction }) {
  const [expanded, setExpanded] = useState(false)
  const group = Boolean(record.groupe)
  const target = group ? { groupe: record.groupe } : { index: record.index ?? index }
  const name = group ? record.categorie : record.plateforme || 'Accès sans nom'
  return (
    <>
      <article className={`activity-row${group ? ' trash-category' : ''}`}>
        <span className="entry-avatar">{group ? <FolderKey size={18} /> : name.slice(0, 2).toUpperCase()}</span>
        <div>
          {group && record.entries.length > 0 ? (
            <button type="button" className="trash-expand" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
              <strong>{name}</strong><ChevronRight size={15} />
            </button>
          ) : <strong>{name}</strong>}
          <span>{group ? `Catégorie · ${record.entries.length} accès` : record.categorie} · {date}</span>
        </div>
        <div className="activity-actions">
          <button className="secondary-button restore-entry" data-index={target.index} type="button" aria-label={group ? `Restaurer la catégorie ${name}` : 'Restaurer l’accès'} onClick={() => onAction('restore-trash', target)}><RotateCcw size={15} /> Restaurer</button>
          <HoldToConfirm className="delete-trash" ariaLabel={group ? `Supprimer définitivement la catégorie ${name}` : 'Supprimer définitivement'} icon={<XCircle size={15} />} doneLabel="Supprimé" onConfirm={() => onAction('delete-trash', target)}>Supprimer</HoldToConfirm>
        </div>
      </article>
      {group && expanded && (
        <div className="trash-children">
          {record.entries.map(entry => <TrashRow key={entry.index} record={entry} date={date} onAction={onAction} />)}
        </div>
      )}
    </>
  )
}
