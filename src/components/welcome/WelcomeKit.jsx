import { useEffect, useRef, useState } from 'react'
import { downloadEmergencyKit, formatRecoveryKeyLines } from '../../lib/emergencyKit.js'
import { Copy, FileDown } from '../ui/icons.js'
import { WelcomeFrame } from './WelcomeFrame.jsx'
import { WelcomeVisual } from './WelcomeVisual.jsx'

// Kit remis à la création du coffre. Cette étape ne se passe pas : la clé n’est montrée qu’ici.
export function WelcomeKit({ recoveryKey, total, onCopy, onFeedback, onContinue }) {
  const [saved, setSaved] = useState(false)
  const [downloaded, setDownloaded] = useState(false)
  const heading = useRef(null)
  useEffect(() => { heading.current?.focus({ preventScroll: true }) }, [])

  function download() {
    try {
      downloadEmergencyKit(recoveryKey)
      setDownloaded(true)
    } catch (_) {
      onFeedback('Le kit PDF n’a pas pu être créé. Recopiez la clé à la main.')
    }
  }

  return (
    <WelcomeFrame progress={total ? { value: 2, total } : null} onSubmit={() => { if (saved) onContinue() }}
      footer={<button className="primary-button" id="confirm-recovery-kit" type="submit" disabled={!saved}>Continuer</button>}>
      <div className="welcome-body">
        <div className="welcome-copy">
          <div className="auth-heading">
            {total && <p>Étape 2 sur {total}</p>}
            <h1 ref={heading} tabIndex={-1}>Gardez votre kit de secours</h1>
            <span>C’est le seul moyen d’ouvrir le coffre si vous oubliez le mot de passe maître.</span>
          </div>
          <div className="recovery-kit">
            <code id="recovery-key-value" aria-label="Clé de récupération">
              {formatRecoveryKeyLines(recoveryKey).map(line => <span key={line}>{line}</span>)}
            </code>
            <div className="settings-actions">
              <button className="secondary-button" id="download-recovery-kit" type="button" onClick={download}><FileDown size={16} /> Télécharger le PDF</button>
              <button className="secondary-button" id="copy-recovery-key" type="button" onClick={() => onCopy(recoveryKey)}><Copy size={15} /> Copier</button>
            </div>
            <p className="recovery-kit-advice">
              {downloaded ? 'Imprimez le PDF puis supprimez-le de l’ordinateur.' : 'Ne la rangez pas dans Clave : toute personne qui la possède peut ouvrir le coffre.'}
            </p>
            <label className="recovery-kit-confirm">
              <input id="recovery-kit-saved" type="checkbox" checked={saved} onChange={event => setSaved(event.target.checked)} />
              <span>J’ai imprimé ou noté cette clé en lieu sûr.</span>
            </label>
          </div>
        </div>
        <WelcomeVisual step="kit" ready={saved} />
      </div>
    </WelcomeFrame>
  )
}
