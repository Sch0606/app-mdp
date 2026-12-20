import { useEffect, useRef, useState } from 'react'
import { normalizeText } from '../../lib/security.js'
import { Pencil, Plus, Search, Trash2 } from '../ui/icons.js'
import { TagChip } from './TagChip.jsx'
import { TagDialog } from './TagDialog.jsx'

export function TagDirectory({ entries, tags, filter, editing, onAction }) {
  const [query, setQuery] = useState('')
  const [task, setTask] = useState(null)
  const options = useRef(null)
  const active = filter.startsWith('tag:') ? filter.slice(4) : null
  const needle = tags.size > 6 ? normalizeText(query).replace(/^#+/, '').replace(/\s+/g, '-') : ''
  const untagged = entries.filter(entry => !entry.tags?.length).length
  const matches = [...tags].filter(([tag]) => tag === active || normalizeText(tag).includes(needle))

  useEffect(() => { setTask(null) }, [active, editing])

  useEffect(() => {
    // Sur une petite fenêtre, la liste reste masquée tant que la tâche est ouverte.
    if (task || editing) return
    const list = options.current
    if (list.scrollHeight > list.clientHeight) {
      list.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' })
    }
  }, [filter, query, tags, task, editing])

  return (
    <section className="tag-directory" aria-label="Étiquettes du coffre">
      <header>
        <strong>{tags.size} étiquette{tags.size > 1 ? 's' : ''}</strong>
        {!editing && <button type="button" className="text-button tag-create" id="create-tag" disabled={!!task}
          aria-label="Créer une étiquette" onClick={() => setTask({ mode: 'create' })}>
          <Plus size={15} /><span>Créer<span className="tag-create-label"> une étiquette</span></span>
        </button>}
        {active && !editing && <>
          <button type="button" className="icon-button" disabled={!!task} title="Modifier le nom ou la couleur" aria-label={`Renommer l’étiquette ${active} ou modifier sa couleur`} onClick={() => setTask({ mode: 'edit', tag: active })}><Pencil size={15} /></button>
          <button type="button" className="icon-button" disabled={!!task} title="Supprimer" aria-label={`Supprimer l’étiquette ${active}`} onClick={() => setTask({ mode: 'remove', tag: active })}><Trash2 size={15} /></button>
        </>}
      </header>
      {tags.size > 6 && <label className="tag-lookup">
        <Search size={15} />
        <input type="search" aria-label="Rechercher une étiquette" placeholder="Rechercher une étiquette" value={query} onChange={event => setQuery(event.target.value)} />
      </label>}
      <div ref={options} className="quick-filters tag-options" role="group" aria-label="Filtrer par étiquette">
        <button type="button" className={filter === 'all' ? 'active' : ''} aria-pressed={filter === 'all'} onClick={() => onAction('filter', 'all')}>Tous</button>
        <button type="button" className={filter === 'untagged' ? 'active' : ''} aria-pressed={filter === 'untagged'} onClick={() => onAction('filter', filter === 'untagged' ? 'all' : 'untagged')}>Sans étiquette <small>{untagged}</small></button>
        {matches.map(([tag, count]) => (
          <TagChip key={tag} tag={tag} as="button" type="button" data-tag={tag} className={`tag-filter${tag === active ? ' active' : ''}`}
            aria-pressed={tag === active} aria-label={`#${tag}, ${count} accès`} title={`#${tag}`} onClick={() => onAction('filter', tag === active ? 'all' : `tag:${tag}`)}>
            <small>{count}</small>
          </TagChip>
        ))}
      </div>
      {!tags.size && <p>Créez une étiquette pour regrouper des accès de plusieurs catégories.</p>}
      {tags.size > 6 && !matches.length && <p>Aucune étiquette trouvée.</p>}
      {task && <TagDialog mode={task.mode} tag={task.tag} tags={tags} onAction={onAction}
        onClose={() => setTask(null)} onSaved={() => { setQuery(''); setTask(null) }} />}
    </section>
  )
}
