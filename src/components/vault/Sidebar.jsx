import { motion } from 'motion/react'
import { FolderKey, LockKeyhole, Plus, Settings, ShieldCheck } from '../ui/icons.js'
import { memo } from 'react'
import { spring } from '../../motion/presets.js'

export const Sidebar = memo(function Sidebar({ categories, activeCategory, onSelect, onCategoryMenu, onAdd, onSettings, onLock }) {
  return (
    <aside className="sidebar">
      <div className="sidebar-brand">
        <span className="sidebar-brand-mark" aria-hidden="true"><ShieldCheck size={17} strokeWidth={2} /></span>
        <span><strong>Clave</strong><small>Vos mots de passe</small></span>
      </div>

      <nav className="categories" aria-label="Catégories">
        <p className="section-label">Catégories</p>
        <ul>
          {Object.keys(categories).map((category) => {
            const active = category === activeCategory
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
        <button id="settings-button" type="button" onClick={onSettings} aria-label="Paramètres" title="Paramètres">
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
