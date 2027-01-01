import { useEffect, useState } from 'react'
import { Dialog } from '../overlays/Dialog.jsx'
import { taskSlot } from '../overlays/TaskPanel.jsx'
import { RefreshCw, ShieldCheck } from '../ui/icons.js'
import { CloudPasswordField } from './CloudPasswordField.jsx'
import { CloudCode } from './CloudCode.jsx'
import { messages } from './CloudSync.jsx'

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
  const { phase, demande, appareils } = link
  const email = demande === 'email'
  const validation = phase === 'validation'
  if (phase === 'mot_de_passe' || validation) {
    function submit(event) {
      event.preventDefault()
      if (busy) return
      if (!validation) {
        const input = event.currentTarget.elements.pairingPassword
        if (!input.value) {
          setInvalid('Saisissez le mot de passe maître.')
          input.focus()
          return
        }
        const value = input.value
        input.value = ''
        setInvalid('')
        run({ association: { ouvrir: value } })
        return
      }
      const { code, facteur } = event.currentTarget.elements
      if (!/^[0-9]{6}$/.test(code.value)) {
        setInvalid('Saisissez exactement 6 chiffres.')
        code.focus()
        return
      }
      const value = code.value
      code.value = ''
      setInvalid('')
      run({ valider_association: { demande, facteur: email ? 'email' : facteur?.value ?? appareils[0].id, code: value } })
    }

    return (
      <Dialog open className="cloud-pairing" labelledBy="cloud-pairing-title"
        title={<>
          <span className="cloud-pairing-symbol" aria-hidden="true">
            {!busy ? <ShieldCheck size={36} /> : <RefreshCw className="spin" size={36} />}
          </span>
          Synchronisation
        </>}
        description={email ? 'Saisissez le code à 6 chiffres envoyé à l’adresse e-mail de votre compte Cloud.' : validation
          ? 'Pour synchroniser ce coffre, saisissez le code à 6 chiffres de votre application d’authentification. Le premier ordinateur peut rester éteint.'
          : 'Code validé. Pour déchiffrer le coffre synchronisé, saisissez son mot de passe maître ici. Vous n’avez pas besoin de rallumer le premier ordinateur.'}
        dismissible={!busy} onClose={closeLink}
        actions={<>
          <button type="button" className="secondary-button" disabled={busy} onClick={closeLink}>Annuler</button>
          <button type="submit" form="cloud-pairing-form" className="primary-button" disabled={busy}>
            {validation ? 'Autoriser' : 'Synchroniser'}
          </button>
        </>}>
        <form key={phase} id="cloud-pairing-form" className="auth-form" onSubmit={submit} autoComplete="off" noValidate onChange={() => setInvalid('')}>
          {validation ? <CloudCode devices={appareils.length > 1 ? appareils : []} label={email ? 'Code reçu par e-mail (6 chiffres)' : 'Code de l’application d’authentification (6 chiffres)'} busy={busy} />
            : <CloudPasswordField name="pairingPassword" label="Mot de passe maître du premier ordinateur"
                busy={busy} focus onError={() => setInvalid('Le mot de passe collé contient un saut de ligne.')} />}
          {(invalid || codeError) && <p className="auth-error" role="alert">{invalid || codeError}</p>}
        </form>
      </Dialog>
    )
  }
  const macKeychain = phase === 'trousseau_mac'
  const retry = ['incertain', 'erreur', 'trousseau', 'stockage', 'indisponible', 'expire'].includes(phase)
  return (
    <Dialog open title={macKeychain ? 'Associer ce Mac' : phase === 'indisponible' ? 'Synchronisation indisponible' : 'Synchronisation interrompue'}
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
