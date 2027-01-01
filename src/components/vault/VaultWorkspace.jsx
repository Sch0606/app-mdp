import { KeyRound, LockKeyhole, Plus, Search, SlidersHorizontal, Star } from '../ui/icons.js'
import { memo, Suspense, useCallback, useMemo, useState } from 'react'
import { createTotpDisplays, TotpContext } from '../../hooks/useTotp.js'
import { allEntries, filterEntries, tagCounts } from '../../lib/security.js'
import { EntryList } from './EntryList.jsx'
import { ActivityList } from './ActivityList.jsx'
import { HealthView } from './HealthView.jsx'
import { SecurityTools } from './SecurityTools.jsx'
import { Sidebar } from './Sidebar.jsx'
import { VaultTabs } from './VaultTabs.jsx'
import { TagDirectory } from './TagDirectory.jsx'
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

export const VaultWorkspace = memo(function VaultWorkspace({ account, report, syncIndicator, state, activityItems, showToolbarLock, detail, editing, onAction }) {
  const [totpDisplays] = useState(createTotpDisplays)
  const isFavorites = state.view === 'favorites'
  const isTags = state.view === 'tags'
  const global = isFavorites || isTags
  const title = isFavorites ? 'Favoris' : isTags ? 'Étiquettes' : state.activeCategory
  const securityEntries = useMemo(() => allEntries(state.categories), [state.categories])
  const favorites = useMemo(() => securityEntries.filter(entry => entry.favorite), [securityEntries])
  const indexed = useMemo(
    () => isFavorites ? favorites : isTags ? securityEntries : securityEntries.filter(entry => entry.category === state.activeCategory),
    [securityEntries, favorites, isFavorites, isTags, state.activeCategory],
  )
  const visible = useMemo(
    () => filterEntries(indexed, state.query, state.filter),
    [indexed, state.query, state.filter],
  )
  const tags = useMemo(() => tagCounts(indexed, isTags ? state.tags : undefined), [indexed, isTags, state.tags])
  const activeTag = isTags && state.filter.startsWith('tag:') ? state.filter.slice(4) : null
  const changeView = useCallback((view) => onAction('view', view), [onAction])
  const selectCategory = useCallback((category) => onAction('select-category', category), [onAction])
  const openCategoryMenu = useCallback((event, category, directRename = false) => {
    onAction(directRename ? 'rename-category' : 'category-menu', { event, category })
  }, [onAction])
  const addCategory = useCallback(() => onAction('add-category'), [onAction])
  const openProfile = useCallback(() => onAction('open-profile'), [onAction])
  const openSettings = useCallback(section => onAction('open-settings', section), [onAction])
  const lock = useCallback(() => onAction('lock'), [onAction])
  const openHealth = useCallback(() => onAction('view', 'health'), [onAction])
  const editEntry = useCallback((entry) => onAction('edit-entry', entry), [onAction])
  const copyEntry = useCallback(entry => onAction('copy-password', entry), [onAction])
  const favoriteEntry = useCallback((entry) => onAction('favorite', entry), [onAction])
  const copyTotp = useCallback((entry) => onAction('totp', entry), [onAction])
  const openEntryMenu = useCallback((event, entry) => onAction('entry-menu', { event, entry }), [onAction])
  const newEntry = useCallback(() => onAction('new-entry'), [onAction])
  const selectEntry = useCallback((entry) => onAction('select-entry', entry), [onAction])

  const workspace = (
    <div className="vault-shell" data-testid="vault-workspace">
      <Sidebar
        account={account}
        syncIndicator={syncIndicator}
        categories={state.categories}
        activeCategory={state.activeCategory}
        view={state.view}
        favoritesCount={favorites.length}
        onView={changeView}
        onSelect={selectCategory}
        onCategoryMenu={openCategoryMenu}
        onAdd={addCategory}
        onProfile={openProfile}
        onSettings={openSettings}
        onLock={lock}
      />

      <main className="main vault-main" data-view={state.view}>
        <header className="vault-header">
          <div className="vault-title">
            <p className="eyebrow">{isTags ? `${visible.length} accès sur ${indexed.length}` : `${indexed.length} accès`}</p>
            <h1 title={title}>{title}</h1>
          </div>
          <VaultTabs view={global ? 'access' : state.view} onChange={changeView} />
          <div className="vault-header-actions">
            <SecurityTools report={report} onOpen={openHealth} />
            {showToolbarLock && <button className="secondary-button toolbar-lock" id="lock-now" type="button" onClick={() => onAction('lock')} aria-label="Verrouiller le coffre" title="Verrouiller"><LockKeyhole size={16} /></button>}
            <button className="primary-button" id="new-access" type="button" aria-label="Ajouter un identifiant" title="Ajouter un identifiant" onClick={() => onAction('new-entry')}><Plus size={17} /> Ajouter un identifiant</button>
          </div>
        </header>

        {state.view === 'access' || global ? (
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
              {isTags ? (
                <TagDirectory entries={indexed} tags={tags} filter={state.filter} editing={editing} onAction={onAction} />
              ) : <div className="quick-filters" role="toolbar" aria-label="Filtres rapides">
                {!isFavorites && <button id="filter-favorites" className={state.filter === 'favorites' ? 'active' : ''} type="button" aria-label="Favoris de la catégorie" aria-pressed={state.filter === 'favorites'} onClick={() => onAction('filter', state.filter === 'favorites' ? 'all' : 'favorites')}><Star size={14} /> Favoris</button>}
                <button id="filter-recent" className={state.filter === 'recent' ? 'active' : ''} type="button" aria-pressed={state.filter === 'recent'} onClick={() => onAction('filter', state.filter === 'recent' ? 'all' : 'recent')}><SlidersHorizontal size={14} /> Récents</button>
                {tags.size > 0 && <span className="quick-filters-divider" aria-hidden="true" />}
                {[...tags.keys()].map((tag) => {
                  const value = `tag:${tag}`
                  const active = state.filter === value
                  return <TagChip key={tag} tag={tag} as="button" type="button" className={`tag-filter${active ? ' active' : ''}`} data-tag={tag} aria-pressed={active} onClick={() => onAction('filter', active ? 'all' : value)} />
                })}
              </div>}
              <EntryList
                entries={visible}
                emptyTag={activeTag && !tags.get(activeTag) ? activeTag : null}
                showCategory={global}
                favoritesOnly={isFavorites}
                filtered={Boolean(state.query.trim()) || state.filter !== 'all'}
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
              <div className="detail-body">
                <Suspense fallback={null}>
                  {detail || <DetailPlaceholder count={isFavorites ? securityEntries.length : indexed.length} />}
                </Suspense>
              </div>
            </aside>
          </div>
        ) : (
          <section className="vault-content vault-wide">
            <div id="task-slot" className="task-slot" />
            {state.view === 'health' && <HealthView report={report} entries={securityEntries} onAction={onAction} />}
            {['history', 'trash'].includes(state.view) && <ActivityList mode={state.view} items={activityItems} onAction={onAction} />}
          </section>
        )}
      </main>
    </div>
  )
  return <TotpContext.Provider value={totpDisplays}>{workspace}</TotpContext.Provider>
})
