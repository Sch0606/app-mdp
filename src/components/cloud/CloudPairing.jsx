import { useEffect, useState } from 'react'
import { Dialog } from '../overlays/Dialog.jsx'
import { taskSlot } from '../overlays/TaskPanel.jsx'
import { RefreshCw, ShieldCheck } from '../ui/icons.js'
import { CloudCode } from './CloudCode.jsx'
import { messages } from './CloudSync.jsx'

const platforms = { windows: 'Windows', macos: 'macOS', linux: 'Linux' }

export function CloudPairing({ link, busy, closeLink, run, error, codeError }) {
  const [invalid, setInvalid] = useState('')
  // Le coffre et les paramètres sont chargés à la demande. Attendre leur
  // point d’ancrage pour que le bouton de verrouillage reste accessible.
  const [slot, setSlot] = useState(null)
  useEffect(() => {
    const locate = () => setSlot(taskSlot())
    const observer = new MutationObserver(locate)
    observer.observe(document.body, { childList: true, subtree: true })
    locate()
    return () => observer.disconnect()
  }, [])
  if (!link || !slot?.isConnected || slot !== taskSlot()) return null
  const { phase, demande, appareils, plateforme } = link
  const validation = phase === 'validation'
  if (phase === 'recherche' || phase === 'suivi' || validation) {
    function submit(event) {
      event.preventDefault()
      if (busy || !validation) return
      const { code, facteur } = event.currentTarget.elements
      if (!/^[0-9]{6}$/.test(code.value)) {
        setInvalid('Saisissez exactement 6 chiffres.')
        code.focus()
        return
      }
      const value = code.value
      code.value = ''
      setInvalid('')
      run({ valider_association: { demande, facteur: facteur?.value ?? appareils[0].id, code: value } })
    }

    return (
      <Dialog open className="cloud-pairing" labelledBy="cloud-pairing-title"
        title={<>
          <span className="cloud-pairing-symbol" aria-hidden="true">
            {validation && !busy ? <ShieldCheck size={36} /> : <RefreshCw className="spin" size={36} />}
          </span>
          Synchronisation
        </>}
        description={validation ? `Autoriser l’accès au coffre sur ${platforms[plateforme]} ?`
          : phase === 'recherche'
            ? 'Sur le premier ordinateur, ouvrez le coffre avec le même compte Clave Cloud. Si la demande ne s’affiche pas, choisissez Paramètres › Sauvegarde › Ajouter un ordinateur.'
            : 'Gardez les deux coffres ouverts pendant l’association.'}
        dismissible={!busy} onClose={closeLink}
        actions={<>
          <button type="button" className="secondary-button" disabled={busy} onClick={closeLink}>Annuler</button>
          {validation && <button type="submit" form="cloud-pairing-form" className="primary-button" disabled={busy}>Autoriser</button>}
        </>}>
        {validation && <form id="cloud-pairing-form" className="auth-form" onSubmit={submit} autoComplete="off" noValidate onChange={() => setInvalid('')}>
          <CloudCode devices={appareils.length > 1 ? appareils : []} label="Code de l’application d’authentification (6 chiffres)" busy={busy} />
          {(invalid || codeError) && <p className="auth-error" role="alert">{invalid || codeError}</p>}
        </form>}
      </Dialog>
    )
  }
  const macKeychain = phase === 'trousseau_mac'
  const retry = ['incertain', 'erreur', 'trousseau', 'stockage'].includes(phase)
  return (
    <Dialog open title={macKeychain ? 'Associer ce Mac' : 'Synchronisation interrompue'}
      labelledBy="cloud-pairing-title" description={error || messages[phase] || messages.erreur}
      dismissible={!busy} onClose={closeLink}
      actions={<>
        <button type="button" className="secondary-button" disabled={busy} onClick={closeLink}>
          {macKeychain ? 'Plus tard' : 'Retour au coffre'}
        </button>
        {macKeychain && <button type="button" className="primary-button" disabled={busy} onClick={() => run('connecter_avec_trousseau')}>
          Utiliser le trousseau de session
        </button>}
        {retry && <button type="button" className="primary-button" disabled={busy} onClick={() => run('connecter')}>Réessayer</button>}
      </>} />
  )
}
