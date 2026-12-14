import { X } from '../ui/icons.js'
import { ModalLayer } from './ModalLayer.jsx'
import { TaskPanel, taskSlot } from './TaskPanel.jsx'

// Les tâches (renommer, sauvegarder, partager…) s'affichent dans la page quand un point
// d'ancrage #task-slot existe ; la fenêtre modale ne sert plus que de repli.
// Avec `modal`, la tâche s'affiche toujours dans une fenêtre centrée (confirmation de
// suppression, création de catégorie).
export function Dialog({ modal = false, open, className = '', title, description, children, onClose, actions, labelledBy, dismissible = true }) {
  const describedBy = description ? `${labelledBy}-description` : undefined
  const body = (
    <>
      <header><h2 id={labelledBy}>{title}</h2>{dismissible && <button className="icon-button" type="button" onClick={onClose} aria-label="Fermer"><X size={18} /></button>}</header>
      {description && <p className="dialog-description" id={describedBy}>{description}</p>}
      {children && <div className="dialog-content">{children}</div>}
      {actions && <footer>{actions}</footer>}
    </>
  )
  const slot = modal ? null : taskSlot()
  if (slot) {
    return (
      <TaskPanel open={open} slot={slot} labelledBy={labelledBy} describedBy={describedBy} className={`dialog ${className}`.trim()} onClose={onClose} closeOnEscape={dismissible}>
        {body}
      </TaskPanel>
    )
  }
  return (
    <ModalLayer
      open={open}
      labelledBy={labelledBy}
      describedBy={describedBy}
      onClose={onClose}
      closeOnBackdrop={dismissible}
      closeOnEscape={dismissible}
      contentClassName={`dialog ${className}`.trim()}
    >
      {body}
    </ModalLayer>
  )
}
