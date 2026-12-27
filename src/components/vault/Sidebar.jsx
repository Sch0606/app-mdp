import { motion } from 'motion/react'
import { FolderKey, LockKeyhole, Plus, Settings, Star, Tag } from '../ui/icons.js'
import { memo } from 'react'
import { spring } from '../../motion/presets.js'
import { CloudSyncIndicator } from '../cloud/CloudSyncIndicator.jsx'

export const Sidebar = memo(function Sidebar({ syncIndicator, categories, activeCategory, view, favoritesCount, onView, onSelect, onCategoryMenu, onAdd, onSettings, onLock }) {
  return (
    <aside className="sidebar">
      <div className="sidebar-brand">
        <img className="sidebar-brand-mark" src="/clave.svg" alt="" />
        <span><strong>Clave</strong><small>Vos mots de passe</small></span>
      </div>

      <nav className="sidebar-shortcuts" aria-label="Coffre">
        <button id="all-favorites" type="button" aria-label={`Favoris, ${favoritesCount} accès`} title="Favoris" aria-current={view === 'favorites' ? 'page' : undefined} onClick={() => onView('favorites')}>
          <Star size={17} /><span>Favoris</span><small>{favoritesCount}</small>
        </button>
        <button id="vault-tags" type="button" aria-label="Étiquettes" title="Étiquettes" aria-current={view === 'tags' ? 'page' : undefined} onClick={() => onView('tags')}>
          <Tag size={17} /><span>Étiquettes</span>
        </button>
      </nav>

      <nav className="categories" aria-label="Catégories">
        <p className="section-label">Catégories</p>
        <ul>
          {Object.keys(categories).map((category) => {
            const active = view !== 'favorites' && view !== 'tags' && category === activeCategory
            return (
              <li key={category} className={active ? 'active' : ''} onContextMenu={(event) => { event.preventDefault(); onCategoryMenu(event, category) }} onDoubleClick={() => onCategoryMenu(null, category, true)}>
                <button type="button" onClick={() => onSelect(category)} aria-label={`${category}, ${categories[category].length} accès`} title={category} aria-current={active ? 'page' : undefined}>
                  {active && <motion.span className="sidebar-selection" layoutId="sidebar-selection" transition={spring} />}
                  <FolderKey size={17} aria-hidden="true" />
                  <span>{category}</span>
                  <small>{categories[category].length}</small>
                </button>
              </li>
            )
          })}
        </ul>
      </nav>

      <button id="add-categorie" className="sidebar-create" type="button" onClick={onAdd} title="Créer une catégorie">
        <Plus size={17} />
        <span>Nouvelle catégorie</span>
      </button>

      <div className="sidebar-footer">
        {syncIndicator && <CloudSyncIndicator status={syncIndicator} onOpen={() => onSettings('backup')} />}
        <button id="settings-button" type="button" onClick={() => onSettings()} aria-label="Paramètres" title="Paramètres">
          <Settings size={18} />
          <span>Paramètres</span>
        </button>
        <button type="button" onClick={onLock} aria-label="Verrouiller le coffre" title="Verrouiller le coffre">
          <LockKeyhole size={18} />
          <span>Verrouiller</span>
        </button>
      </div>
    </aside>
  )
})
