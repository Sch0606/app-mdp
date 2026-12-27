import { useEffect, useState } from 'react'
import { tauri } from '../../lib/tauri.js'
import { cloudPasswordError } from '../../lib/cloudPassword.js'
import { Plus, ShieldCheck } from '../ui/icons.js'
import { CloudCode } from './CloudCode.jsx'
import { CloudPasswordField } from './CloudPasswordField.jsx'

const titles = {
  list: 'Applications associées',
  add: 'Associer un appareil',
  pair: 'Scanner le code QR',
  remove: 'Retirer cet appareil ?',
}

export function CloudSecurity({ onBack, onSession }) {
  const [step, setStep] = useState('list')
  const [devices, setDevices] = useState(null)
  const [target, setTarget] = useState(null)
  const [qr, setQr] = useState('')
  const [uri, setUri] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const others = devices?.filter(device => device.id !== target?.id) || []

  function change(next, device = null) {
    setStep(next)
    setTarget(device)
    setQr('')
    setUri('')
    setNotice('')
    setError('')
  }

  async function load() {
    setBusy(true)
    setError('')
    try {
      const result = await tauri.invoke('lister_appareils_cloud')
      if (!Array.isArray(result?.appareils)) throw 'Liste indisponible. Reconnectez-vous.'
      setDevices(result.appareils)
    } catch (reason) {
      setError(typeof reason === 'string' ? reason : 'Liste indisponible. Réessayez.')
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    const timer = setTimeout(load, 0)
    return () => clearTimeout(timer)
  }, [])

  // Effacer également la représentation du secret à l’expiration de l’association.
  useEffect(() => {
    if (step !== 'pair') return
    const timer = setTimeout(() => {
      change('list')
      setError('Association expirée. Recommencez avec un nouveau code QR.')
      tauri.invoke('annuler_verification_cloud').catch(() => {})
    }, 600_000)
    return () => clearTimeout(timer)
  }, [step])

  async function run(command, args) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const result = await tauri.invoke(command, args)
      if (result?.association) {
        change('pair')
        setQr(result.association)
      } else if (result?.uri) {
        setUri(result.uri)
      } else if (typeof result === 'string') {
        change('list')
        onSession(result)
        if (result.startsWith('connecte')) {
          if (command === 'activer_appareil_cloud') setNotice('Appareil vérifié. Son code sera demandé à la connexion.')
          if (command === 'retirer_appareil_cloud') setNotice('Appareil retiré.')
          setDevices(null)
          await load()
        }
      } else {
        setError('Réponse inattendue de Clave Cloud.')
      }
    } catch (reason) {
      setError(typeof reason === 'string' ? reason : 'Opération impossible. Réessayez.')
    } finally {
      setBusy(false)
    }
  }

  function submit(event) {
    event.preventDefault()
    const { elements } = event.currentTarget
    const code = elements.code?.value
    if (elements.code && !/^[0-9]{6}$/.test(code)) {
      setError('Saisissez exactement 6 chiffres.')
      elements.code.focus()
      return
    }
    if (step === 'pair') {
      elements.code.value = ''
      setUri('')
      return run('activer_appareil_cloud', { code })
    }
    const motDePasseCloud = elements.cloudPassword.value
    const problem = cloudPasswordError(motDePasseCloud, false)
    if (problem) {
      setError(problem)
      elements.cloudPassword.focus()
      return
    }
    if (step === 'add' && !elements.nom.value.trim()) {
      setError('Saisissez un nom pour cet appareil.')
      elements.nom.focus()
      return
    }
    const proof = { motDePasseCloud, facteur: elements.facteur?.value, code }
    elements.cloudPassword.value = ''
    if (elements.code) elements.code.value = ''
    if (step === 'add') run('associer_appareil_cloud', { nom: elements.nom.value.trim(), ...proof })
    else run('retirer_appareil_cloud', { appareil: target.id, ...proof })
  }

  return (
    <>
      <div className="auth-heading">
        <p className="cloud-state"><ShieldCheck size={16} aria-hidden="true" /> Sécurité du compte Cloud</p>
        <h1>{titles[step]}</h1>
        {step === 'list' && <span>Associez deux appareils indépendants pour garder un accès en cas de perte. Sans appareil disponible, la récupération du compte sera impossible.</span>}
        {step === 'add' && <span>Confirmez votre identité avant d’ajouter une application. Après activation, un code sera aussi nécessaire à chaque nouvelle connexion Cloud.</span>}
        {step === 'remove' && <span>Pour retirer « <bdi>{target.name}</bdi> », confirmez votre mot de passe Cloud et le code d’un autre appareil que vous gardez.</span>}
        {step === 'pair' && <span>Dans Google Authenticator, Microsoft Authenticator ou Aegis, ajoutez un compte TOTP. Ne partagez jamais cette image ni son adresse.</span>}
      </div>
      <form className="auth-form" key={step} onSubmit={submit} autoComplete="off" noValidate onChange={() => setError('')}>
        {step === 'list' && devices && (
          <>
            {devices.length === 0 && <p className="cloud-notice">Aucun appareil vérifié. Associez-en un avant d’oublier votre mot de passe.</p>}
            {devices.length > 0 && (
              <ul className="cloud-devices" aria-label="Appareils vérifiés">
                {devices.map(device => (
                  <li key={device.id}>
                    <bdi>{device.name}</bdi>
                    {devices.length > 1 && <button className="text-button" type="button" disabled={busy}
                      aria-label={`Retirer ${device.name}`} onClick={() => change('remove', device)}>Retirer</button>}
                  </li>
                ))}
              </ul>
            )}
            {devices.length === 1 && <p className="cloud-notice">Pour retirer le dernier appareil, vérifiez-en d’abord un second.</p>}
            {devices.length < 10 ? (
              <button type="button" className="primary-button auth-submit" disabled={busy} onClick={() => change('add')}>
                <Plus size={16} aria-hidden="true" /> {devices.length === 1 ? 'Associer un second appareil' : 'Associer un appareil'}
              </button>
            ) : <p className="cloud-notice">Limite de dix appareils atteinte.</p>}
          </>
        )}
        {step === 'list' && !devices && (busy
          ? <p role="status">Lecture des appareils…</p>
          : <button type="button" className="secondary-button" onClick={load}>Actualiser la liste</button>)}
        {step === 'add' && (
          <>
            <label htmlFor="cloud-device">Nom de l’appareil</label>
            <input id="cloud-device" name="nom" maxLength={40} autoFocus required disabled={busy} placeholder="Téléphone personnel" />
          </>
        )}
        {(step === 'add' || step === 'remove') && (
          <>
            <CloudPasswordField label="Mot de passe Cloud actuel" busy={busy} onError={setError} focus={step === 'remove'} />
            {others.length > 0 && <CloudCode devices={others} busy={busy} focus={false} />}
          </>
        )}
        {step === 'pair' && (
          <>
            <img className="cloud-qr" draggable="false" alt="Code QR d’association" src={`data:image/svg+xml;base64,${qr}`} />
            <button type="button" className="text-button auth-link" disabled={busy}
              onClick={() => uri ? setUri('') : run('afficher_uri_cloud')}>
              {uri ? 'Masquer l’adresse secrète' : 'Afficher l’adresse otpauth://'}
            </button>
            {uri && <textarea className="cloud-uri" aria-label="Adresse secrète" readOnly value={uri} onFocus={event => event.target.select()} />}
            <CloudCode label="Premier code à 6 chiffres" busy={busy} focus={false} />
          </>
        )}
        {error && <p className="auth-error" role="alert">{error}</p>}
        {notice && <p className="cloud-notice" role="status">{notice}</p>}
        {step !== 'list' && (
          <button type="submit" className={step === 'remove' ? 'danger-button auth-submit' : 'primary-button auth-submit'} disabled={busy}>
            {busy ? 'Vérification…' : step === 'pair' ? 'Activer l’appareil' : step === 'remove' ? 'Confirmer le retrait' : 'Obtenir le code QR'}
          </button>
        )}
        <button type="button" className="text-button auth-link" disabled={busy} onClick={() => {
          if (step === 'list') onBack()
          else if (step === 'pair') run('annuler_verification_cloud')
          else change('list')
        }}>{step === 'list' ? 'Retour au compte' : 'Annuler'}</button>
      </form>
    </>
  )
}
