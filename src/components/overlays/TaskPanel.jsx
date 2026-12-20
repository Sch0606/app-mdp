import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

const FOCUSABLE = 'input:not(:disabled), textarea:not(:disabled), select:not(:disabled), button:not(:disabled), [tabindex]:not([tabindex="-1"])'

// Tâche intégrée à la page : remplace les fenêtres modales. Elle s'affiche dans le
// point d'ancrage #task-slot (fiche de droite du coffre, haut des paramètres), prend le
// focus, se ferme avec Échap et rend le focus à l'élément qui l'a ouverte.
function TaskSurface({ labelledBy, describedBy, className, onClose, closeOnEscape, children }) {
  const reduced = useReducedMotion()
  const panelRef = useRef(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  // Capturé au premier rendu : un champ en autoFocus prend le focus avant les effets.
  const [previous] = useState(() => document.activeElement)

  useEffect(() => {
    const panel = panelRef.current
    const target = panel?.querySelector('[autofocus]') || panel?.querySelector('input:not(:disabled), textarea:not(:disabled)') || panel?.querySelector(FOCUSABLE) || panel
    const frame = requestAnimationFrame(() => {
      target?.focus?.({ preventScroll: true })
      panel?.scrollIntoView?.({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' })
    })
    return () => {
      cancelAnimationFrame(frame)
      // Rend le focus à l'élément d'origine si la tâche le détenait encore (ou l'a perdu
      // en disparaissant). setTimeout plutôt que requestAnimationFrame, suspendu en arrière-plan.
      setTimeout(() => {
        // En mode strict, React rejoue l’effet sans fermer le panneau.
        if (panel?.isConnected) return
        const active = document.activeElement
        const lost = !active || active === document.body || !active.isConnected
        if ((lost || panel?.contains(active)) && previous?.isConnected) previous.focus?.({ preventScroll: true })
      }, 0)
    }
  }, [])

  return (
    <motion.section
      ref={panelRef}
      role="dialog"
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      className={`task-panel ${className || ''}`.trim()}
      tabIndex={-1}
      initial={reduced ? { opacity: 0 } : { opacity: 0, y: 12, scale: 0.99 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={reduced ? { opacity: 0 } : { opacity: 0, y: -6, transition: { duration: 0.12 } }}
      transition={{ duration: reduced ? 0.01 : 0.24, ease: [0.22, 1, 0.36, 1] }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !closeOnEscape) return
        event.preventDefault()
        event.stopPropagation()
        onCloseRef.current?.()
      }}
    >
      {children}
    </motion.section>
  )
}

export function taskSlot() {
  return typeof document === 'undefined' ? null : document.getElementById('task-slot')
}

export function TaskPanel({ open, slot, ...props }) {
  if (!slot) return null
  return createPortal(
    <AnimatePresence>{open && <TaskSurface key="task" {...props} />}</AnimatePresence>,
    slot,
  )
}
