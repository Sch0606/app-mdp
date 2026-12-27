import { motion, useReducedMotion } from 'motion/react'
import { motionProps } from '../../motion/presets.js'
import { Card } from '../ui/index.js'
import { CloudDownload, ExternalLink, Sparkles, X } from '../ui/icons.js'
import { ReleaseNotes } from './ReleaseNotes.jsx'

// Notification persistante, sans prise de focus ni blocage du coffre.
export function UpdateNotice({ updates, onOpenNotes }) {
  const reduced = useReducedMotion()
  const { release, available, installing, installError, restartRequired, dismiss } = updates
  const news = release?.unread
  const missed = news ? [release, ...(release.history || []).filter(item => item.unread)] : []
  const title = news ? 'Nouveautés de Clave' : restartRequired ? 'Mise à jour installée' : 'Mise à jour disponible'
  const subtitle = missed.length > 1
    ? `Versions ${missed.at(-1).version} à ${release.version}`
    : news ? `Version ${release.version} installée` : `Clave ${available.version}`

  return (
    <motion.section
      className="update-notice"
      aria-labelledby="update-title"
      {...motionProps(reduced)}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || installing) return
        event.stopPropagation()
        dismiss()
      }}
    >
      <Card>
        <header>
          <span className="settings-icon">{news ? <Sparkles size={21} /> : <CloudDownload size={21} />}</span>
          <div aria-live="polite">
            <h2 id="update-title">{title}</h2>
            <p>{subtitle}</p>
          </div>
          {news && <button className="icon-button" type="button" aria-label="Fermer les nouveautés" onClick={dismiss}><X size={17} /></button>}
        </header>
        {news ? (
          <>
            {!release.notes && <button className="text-button" type="button" onClick={onOpenNotes}>Voir les notes sur GitHub <ExternalLink size={15} /></button>}
            {(release.notes || missed.length > 1) && <ReleaseNotes releases={missed} />}
          </>
        ) : (
          <>
            {installError && <p className="update-error" role="alert">{installError}</p>}
            <footer>
              <button className="secondary-button" type="button" disabled={installing} onClick={dismiss}>Plus tard</button>
              <button className="primary-button" type="button" disabled={updates.busy} onClick={updates.install}>
                {installing ? 'Installation…' : restartRequired ? 'Redémarrer Clave' : 'Installer puis redémarrer'}
              </button>
            </footer>
          </>
        )}
      </Card>
    </motion.section>
  )
}
