import { useEffect, useRef, useState } from 'react'
import { browsers, installSteps } from '../../lib/extensionGuide.js'
import { Segmented } from '../ui/index.js'
import { CheckCircle2, Copy, FolderKey, Info, RefreshCw } from '../ui/icons.js'

export function ExtensionGuide({ autofill, focused, onAction }) {
  const [browser, setBrowser] = useState('chrome')
  const [folder, setFolder] = useState('')
  const [busy, setBusy] = useState(false)
  const card = useRef(null)

  useEffect(() => {
    if (focused) card.current?.scrollIntoView({ block: 'start' })
  }, [focused])

  async function prepare() {
    setBusy(true)
    try {
      setFolder(await onAction('prepare-extension') || '')
    } finally {
      setBusy(false)
    }
  }

  const extras = {
    folder: {
      done: Boolean(folder),
      action: <button className="secondary-button" id="prepare-extension" type="button" disabled={busy} onClick={prepare}><FolderKey size={15} /> {busy ? 'Préparation…' : folder ? 'Recréer le dossier' : 'Créer le dossier'}</button>,
      extra: folder && <small className="extension-folder" role="status">Dossier prêt : Documents › {folder}</small>,
    },
    page: { action: <button className="secondary-button" type="button" onClick={() => onAction('copy-text', { value: installSteps(browser)[1].address, message: 'Adresse copiée.' })}><Copy size={15} /> Copier l’adresse</button> },
    developer: { extra: <span className="extension-mock" aria-hidden="true">Mode développeur <i /></span> },
    link: { done: autofill.extensionConnected, action: <button className="secondary-button" type="button" disabled={!autofill.tokenPreview} onClick={() => onAction('copy-autofill-token')}><Copy size={15} /> Copier le code</button> },
  }
  const steps = [
    { title: 'Autorisez l’extension dans Clave', text: 'Activez l’interrupteur « Autoriser l’extension Clave » ci-dessus.', done: autofill.enabled },
    ...installSteps(browser).map(step => ({ ...step, ...extras[step.id] })),
    { title: 'Essayez sur un site', text: 'Coffre ouvert, allez sur la page de connexion d’un site enregistré dans Clave et cliquez dans le champ de l’identifiant. Clave propose votre compte.' },
  ]

  return (
    <article ref={card} className="settings-card settings-card-wide" id="extension-guide" aria-labelledby="extension-guide-title">
      <div className="autofill-heading">
        <div><p className="section-label">Guide pas à pas</p><h2 id="extension-guide-title">Installer l’extension</h2></div>
        <Segmented ariaLabel="Navigateur" value={browser} onChange={setBrowser} items={browsers} />
      </div>
      <p className="settings-copy">L’extension n’est pas encore sur le Chrome Web Store. Son installation se fait à la main, une seule fois par navigateur. Comptez cinq minutes.</p>
      <ol className="extension-steps">
        {steps.map(({ title, text, address, done, action, extra }, index) => (
          <li key={title} data-done={done || undefined}>
            <span className="extension-step-number" aria-hidden="true">{done ? <CheckCircle2 size={18} /> : index + 1}</span>
            <div>
              <h3>{title}</h3>
              <p>{text}</p>
              {address && <code>{address}</code>}
              {extra}
              {action}
            </div>
          </li>
        ))}
      </ol>
      <div className="desktop-autofill-guide">
        <Info size={16} />
        <div>
          <p><strong>Rien ne s’affiche ?</strong> Vérifiez que Clave est lancé et le coffre ouvert, puis rechargez la page du site.</p>
          <p><strong>Après une mise à jour de Clave :</strong> le dossier est mis à jour tout seul. Redémarrez simplement le navigateur, ou cliquez sur <RefreshCw size={12} /> sur la carte Clave de la page des extensions.</p>
        </div>
      </div>
    </article>
  )
}
