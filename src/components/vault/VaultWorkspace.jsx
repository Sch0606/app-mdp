import { KeyRound, LockKeyhole, Plus, Search, SlidersHorizontal, Star } from '../ui/icons.js'
import { memo, useCallback, useMemo } from 'react'
import { collectTags, filterEntries } from '../../lib/security.js'
import { EntryList } from './EntryList.jsx'
import { ActivityList } from './ActivityList.jsx'
import { HealthView } from './HealthView.jsx'
import { SecurityTools } from './SecurityTools.jsx'
import { Sidebar } from './Sidebar.jsx'
import { VaultTabs } from './VaultTabs.jsx'
import { TagChip } from './TagChip.jsx'

function DetailPlaceholder({ count }) {
  return (
    <div className="detail-placeholder">
      <span aria-hidden="true"><KeyRound size={28} /></span>
      <h2>{count ? 'Sélectionnez un accès' : 'Votre coffre est prêt'}</h2>
      <p>{count ? 'Ses identifiants s’affichent ici, prêts à être copiés.' : 'Ajoutez un premier accès : sa fiche s’affichera ici.'}</p>
      <div className="detail-shortcuts">
        <span><kbd>Ctrl</kbd><kbd>K</kbd> Rechercher partout</span>
        <span><kbd>Double-clic</kbd> Modifier un accès</span>
      </div>
    </div>
  )
}

export const VaultWorkspace = memo(function VaultWorkspace({ report, state, activityItems, showToolbarLock, detail, onAction }) {
  const source = state.categories[state.activeCategory] || []
  const indexed = useMemo(
    () => source.map((entry, index) => ({ ...entry, category: state.activeCategory, index })),
    [source, state.activeCategory],
  )
  const visible = useMemo(
    () => filterEntries(indexed, state.query, state.filter),
    [indexed, state.query, state.filter],
  )
  const tags = useMemo(() => collectTags(indexed), [indexed])
  const securityEntries = useMemo(
    () => Object.entries(state.categories).flatMap(([category, entries]) =>
      entries.map((entry, index) => ({ ...entry, category, index })),
    ),
    [state.categories],
  )
  const selectCategory = useCallback((category) => onAction('select-category', category), [onAction])
  const openCategoryMenu = useCallback((event, category, directRename = false) => {
    onAction(directRename ? 'rename-category' : 'category-menu', { event, category })
  }, [onAction])
  const addCategory = useCallback(() => onAction('add-category'), [onAction])
  const openSettings = useCallback(() => onAction('open-settings'), [onAction])
  const lock = useCallback(() => onAction('lock'), [onAction])
  const openHealth = useCallback(() => onAction('view', 'health'), [onAction])
  const editEntry = useCallback((entry) => onAction('edit-entry', entry), [onAction])
  const copyEntry = useCallback(entry => onAction('copy-password', entry), [onAction])
  const favoriteEntry = useCallback((entry) => onAction('favorite', entry), [onAction])
  const copyTotp = useCallback((entry) => onAction('totp', entry), [onAction])
  const openEntryMenu = useCallback((event, entry) => onAction('entry-menu', { event, entry }), [onAction])
  const newEntry = useCallback(() => onAction('new-entry'), [onAction])
  const selectEntry = useCallback((entry) => onAction('select-entry', entry), [onAction])

  return (
    <div className="vault-shell" data-testid="vault-workspace">
      <Sidebar
        categories={state.categories}
        activeCategory={state.activeCategory}
        onSelect={selectCategory}
        onCategoryMenu={openCategoryMenu}
        onAdd={addCategory}
        onSettings={openSettings}
        onLock={lock}
      />

      <main className="main vault-main" data-view={state.view}>
        <header className="vault-header">
          <div className="vault-title">
            <p className="eyebrow">{source.length} accès</p>
            <h1>{state.activeCategory}</h1>
          </div>
          <VaultTabs view={state.view} onChange={(view) => onAction('view', view)} />
          <div className="vault-header-actions">
            <SecurityTools report={report} onOpen={openHealth} />
            {showToolbarLock && <button className="secondary-button toolbar-lock" id="lock-now" type="button" onClick={() => onAction('lock')} aria-label="Verrouiller le coffre" title="Verrouiller"><LockKeyhole size={16} /></button>}
            <button className="primary-button" id="new-access" type="button" aria-label="Ajouter un identifiant" title="Ajouter un identifiant" onClick={() => onAction('new-entry')}><Plus size={17} /> Ajouter un identifiant</button>
          </div>
        </header>

        {state.view === 'access' ? (
          <div className="vault-split">
            <section className="list-column" aria-label="Accès">
              <div className="toolbar">
                <label className="search-box">
                  <Search size={17} aria-hidden="true" />
                  <span className="sr-only">Recherche</span>
                  <input id="search-input" type="search" value={state.query} onChange={(event) => onAction('query', event.target.value)} placeholder="Rechercher, ou #étiquette" />
                  <kbd aria-hidden="true">Ctrl K</kbd>
                </label>
              </div>
              <div className="quick-filters" role="toolbar" aria-label="Filtres rapides">
                <button id="filter-favorites" className={state.filter === 'favorites' ? 'active' : ''} type="button" aria-pressed={state.filter === 'favorites'} onClick={() => onAction('filter', state.filter === 'favorites' ? 'all' : 'favorites')}><Star size={14} /> Favoris</button>
                <button id="filter-recent" className={state.filter === 'recent' ? 'active' : ''} type="button" aria-pressed={state.filter === 'recent'} onClick={() => onAction('filter', state.filter === 'recent' ? 'all' : 'recent')}><SlidersHorizontal size={14} /> Récents</button>
                {tags.length > 0 && <span className="quick-filters-divider" aria-hidden="true" />}
                {tags.slice(0, 12).map((tag) => {
                  const value = `tag:${tag}`
                  const active = state.filter === value
                  return <TagChip key={tag} tag={tag} as="button" type="button" className={`tag-filter${active ? ' active' : ''}`} data-tag={tag} aria-pressed={active} onClick={() => onAction('filter', active ? 'all' : value)} />
                })}
              </div>
              <EntryList
                entries={visible}
                report={report}
                selected={state.selected}
                onSelect={selectEntry}
                onEdit={editEntry}
                onCopy={copyEntry}
                onFavorite={favoriteEntry}
                onTotp={copyTotp}
                onMenu={openEntryMenu}
                onNew={newEntry}
              />
            </section>
            <aside className="detail-pane" aria-label="Fiche de l’accès" data-open={detail ? 'true' : undefined}>
              <div id="task-slot" className="task-slot" />
              <div className="detail-body">{detail || <DetailPlaceholder count={source.length} />}</div>
            </aside>
          </div>
        ) : (
          <section className="vault-content vault-wide">
            <div id="task-slot" className="task-slot" />
            {state.view === 'health'
              ? <HealthView report={report} entries={securityEntries} onAction={onAction} />
              : <ActivityList mode={state.view} items={activityItems} onAction={onAction} />}
          </section>
        )}
      </main>
    </div>
  )
})
