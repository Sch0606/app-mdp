import { motion, useReducedMotion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { motionProps } from '../../motion/presets.js'
import { browsers, installSteps } from '../../lib/extensionGuide.js'
import { errorMessage, tauri } from '../../lib/tauri.js'
import { ArrowLeft, CheckCircle2, Copy, FolderKey, RefreshCw } from '../ui/icons.js'
import { Segmented } from '../ui/index.js'
import { WelcomeFrame } from './WelcomeFrame.jsx'

// Installation de l’extension pendant le parcours, une action à la fois.
export function WelcomeExtension({ position, total, onAction, onBack, onNext, onSkip }) {
  const reduced = useReducedMotion()
  const [browser, setBrowser] = useState('chrome')
  const [index, setIndex] = useState(0)
  const [folder, setFolder] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [connected, setConnected] = useState(false)
  const heading = useRef(null)
  const steps = installSteps(browser)
  const { id, title, text, address } = steps[index]
  const last = index === steps.length - 1

  // L’extension doit être autorisée pour pouvoir répondre au test de liaison.
  useEffect(() => {
    let active = true
    tauri.invoke('set_autofill_enabled', { enabled: true })
      .then(status => { if (active) setConnected(Boolean(status?.extensionConnected)) })
      .catch(cause => { if (active) setError(errorMessage(cause, 'L’extension n’a pas pu être autorisée.')) })
    return () => { active = false }
  }, [])

  useEffect(() => { heading.current?.focus({ preventScroll: true }) }, [index])

  // Attend que l’utilisateur ait collé le code dans le navigateur.
  useEffect(() => {
    if (!last || connected) return undefined
    let active = true
    const timer = setInterval(() => {
      tauri.invoke('autofill_status').then(status => {
        if (active && status?.extensionConnected) setConnected(true)
      }).catch(() => {})
    }, 1500)
    return () => { active = false; clearInterval(timer) }
  }, [last, connected])

  async function prepare() {
    setBusy(true)
    setError('')
    try {
      setFolder(await tauri.invoke('preparer_extension'))
    } catch (cause) {
      setError(errorMessage(cause, 'Le dossier n’a pas pu être créé.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <WelcomeFrame busy={busy} progress={{ value: position, total }} onSkip={onSkip} onSubmit={() => last ? onNext() : setIndex(index + 1)} footer={<>
      <button className="secondary-button" type="button" onClick={() => index ? setIndex(index - 1) : onBack()}><ArrowLeft size={16} /> Retour</button>
      {!connected && <button className="text-button" id="extension-later" type="button" onClick={onNext}>Installer plus tard</button>}
      <button className="primary-button" id="welcome-next" type="submit" disabled={busy || (id === 'folder' && !folder) || (last && !connected)}>{last ? 'Continuer' : 'C’est fait'}</button>
    </>}>
      <div className="welcome-body">
        <motion.div key={id} className="welcome-copy" {...motionProps(reduced)}>
          <div className="auth-heading">
            <p>Étape {position} sur {total} · Extension, {index + 1} sur {steps.length}</p>
            <h1 ref={heading} tabIndex={-1}>{title}</h1>
            <span>{text}</span>
          </div>
          <div className="welcome-extension-actions">
            {id === 'folder' && <>
              <Segmented ariaLabel="Navigateur" value={browser} onChange={setBrowser} items={browsers} />
              <button className="secondary-button" id="prepare-extension" type="button" disabled={busy} onClick={prepare}><FolderKey size={15} /> {busy ? 'Préparation…' : folder ? 'Recréer le dossier' : 'Créer le dossier'}</button>
              {folder && <small className="extension-folder" role="status">Dossier prêt : Documents › {folder}</small>}
            </>}
            {id === 'page' && <>
              <code>{address}</code>
              <button className="secondary-button" type="button" onClick={() => onAction('copy-text', { value: address, message: 'Adresse copiée.' })}><Copy size={15} /> Copier l’adresse</button>
            </>}
            {id === 'developer' && <span className="extension-mock" aria-hidden="true">Mode développeur <i /></span>}
            {id === 'link' && <>
              <button className="secondary-button" type="button" onClick={() => onAction('copy-autofill-token')}><Copy size={15} /> Copier le code</button>
              <span className="welcome-link-status" role="status" data-connected={connected || undefined}>
                {connected ? <><CheckCircle2 size={16} /> Extension connectée</> : <><RefreshCw className="spin" size={15} /> En attente de l’extension…</>}
              </span>
            </>}
            {error && <p className="auth-error" role="alert">{error}</p>}
          </div>
        </motion.div>
        <div className="welcome-visual" aria-hidden="true">
          <ol className="welcome-checklist">
            {steps.map((step, position) => {
              const done = position < index || (step.id === 'link' && connected)
              return (
                <li key={step.id} data-state={done ? 'done' : position === index ? 'current' : undefined}>
                  <span className="extension-step-number">{done ? <CheckCircle2 size={18} /> : position + 1}</span>{step.title}
                </li>
              )
            })}
          </ol>
        </div>
      </div>
    </WelcomeFrame>
  )
}
