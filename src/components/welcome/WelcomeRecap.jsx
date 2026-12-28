import { motion, useReducedMotion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { motionProps } from '../../motion/presets.js'
import { applyChoices } from '../../lib/welcome.js'
import { AuroraBackdrop, Beam } from '../ui/index.js'
import { AlertTriangle, CheckCircle2, EyeOff, Fingerprint, Globe2, Laptop, LockKeyhole, RefreshCw, Upload } from '../ui/icons.js'

const settings = [
  ['desktop', 'Applications de bureau', Laptop],
  ['extension', 'Sites web', Globe2],
  ['systemLock', 'Verrouillage avec l’ordinateur', LockKeyhole],
  ['screenProtection', 'Protection des captures d’écran', EyeOff],
]

const details = {
  done: 'Activé',
  install: 'Autorisé. Il reste à installer l’extension.',
  permission: 'Activé. macOS demande encore votre autorisation.',
  unsupported: 'Non disponible sur ce système',
}
const actions = { install: 'Installer', permission: 'Autoriser' }

export function WelcomeRecap({ biometryLabel, choices, baseline, onApplied, onOpenSettings, onFinish }) {
  const reduced = useReducedMotion()
  const [results, setResults] = useState({})
  const [busy, setBusy] = useState(true)
  const heading = useRef(null)

  useEffect(() => {
    let active = true
    heading.current?.focus({ preventScroll: true })
    applyChoices(choices, (id, result) => {
      if (active) setResults(current => ({ ...current, [id]: result }))
    }, { baseline }).finally(() => {
      if (!active) return
      setBusy(false)
      onApplied()
    })
    return () => { active = false }
  }, [choices, baseline, onApplied])

  return (
    <motion.main className="auth-shell" aria-label="Coffre prêt" {...motionProps(reduced)}>
      <AuroraBackdrop />
      <Beam active busy={busy} className="auth-beam">
        <section className="auth-panel welcome-recap">
          <img className="auth-brand-mark" src="/clave.svg" alt="" />
          <div className="auth-heading">
            <h1 ref={heading} tabIndex={-1}>Tout est en place</h1>
            <span role="status">{busy ? 'Application de vos choix…' : 'Vous pourrez tout modifier dans les paramètres.'}</span>
          </div>
          <ul className="welcome-results">
            {biometryLabel && (
              <li>
                <span className="settings-icon"><Fingerprint size={18} /></span>
                <span className="welcome-choice-copy"><strong>{biometryLabel}</strong><small>Activé</small></span>
                <CheckCircle2 size={18} />
              </li>
            )}
            {settings.filter(([id]) => choices[id] || results[id]).map(([id, label, Icon]) => {
              const { state, message } = results[id] || {}
              const failed = state === 'error'
              return (
                <li key={id} data-state={state}>
                  <span className="settings-icon"><Icon size={18} /></span>
                  <span className="welcome-choice-copy"><strong>{label}</strong><small>{message || details[state] || 'En attente…'}</small></span>
                  {actions[state]
                    ? <button className="secondary-button" type="button" disabled={busy} aria-label={`${actions[state]} : ${label}`} onClick={() => onOpenSettings(id === 'extension' ? 'extension' : 'autofill')}>{actions[state]}</button>
                    : !state ? <RefreshCw className="spin" size={17} /> : failed || state === 'unsupported' ? <AlertTriangle size={18} /> : <CheckCircle2 size={18} />}
                </li>
              )
            })}
            <li>
              <span className="settings-icon"><Upload size={18} /></span>
              <span className="welcome-choice-copy"><strong>Vos mots de passe actuels</strong><small>Depuis un navigateur ou une autre application</small></span>
              <button className="secondary-button" type="button" disabled={busy} onClick={() => onOpenSettings('backup')}>Importer</button>
            </li>
          </ul>
          <button className="primary-button auth-submit" id="finish-welcome" type="button" disabled={busy} onClick={onFinish}>Ouvrir mon coffre</button>
        </section>
      </Beam>
    </motion.main>
  )
}
