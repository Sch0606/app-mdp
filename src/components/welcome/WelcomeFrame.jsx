import { motion, useReducedMotion } from 'motion/react'
import { motionProps } from '../../motion/presets.js'
import { AuroraBackdrop, Beam } from '../ui/index.js'

// Cadre commun à l’accueil et aux étapes.
export function WelcomeFrame({ progress, busy = false, onSkip, onSubmit, footer, children }) {
  const reduced = useReducedMotion()
  function submit(event) {
    event.preventDefault()
    if (!busy) onSubmit(event.currentTarget)
  }
  return (
    <motion.main className="auth-shell" aria-label="Premiers pas" {...motionProps(reduced)} exit={{ opacity: 0, transition: { duration: reduced ? 0.01 : 0.2 } }}>
      <AuroraBackdrop />
      <Beam active busy={busy} className="auth-beam">
        <form className="auth-panel welcome-panel" onSubmit={submit}>
          <header className="welcome-header">
            <img className="auth-brand-mark" src="/clave.svg" alt="Clave" />
            {progress && (
              <div className="welcome-progress" role="progressbar" aria-label="Progression" aria-valuemin={1} aria-valuemax={progress.total} aria-valuenow={progress.value} aria-valuetext={`Étape ${progress.value} sur ${progress.total}`}>
                {Array.from({ length: progress.total }, (_, position) => <span key={position} data-done={position < progress.value || undefined} />)}
              </div>
            )}
            {onSkip && <button className="text-button" id="skip-welcome" type="button" disabled={busy} onClick={onSkip}>Configurer plus tard</button>}
          </header>
          {children}
          <footer className="welcome-footer">{footer}</footer>
        </form>
      </Beam>
    </motion.main>
  )
}
