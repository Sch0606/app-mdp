import { useEffect, useState } from 'react'
import { portal } from '../../lib/cloudPortal.js'
import { cloudPasswordError } from '../../lib/cloudPassword.js'
import { CloudAddressChange } from './CloudAddressChange.jsx'
import { CloudSecuritySummary } from './CloudSecuritySummary.jsx'
import { CloudSetupKey } from './CloudSetupKey.jsx'
import { CloudCode } from './CloudCode.jsx'
import { CloudPasswordField } from './CloudPasswordField.jsx'

const titles = {
  password: 'Modifier le mot de passe Cloud',
  disable: 'Désactiver la validation en deux étapes ?',
  add: 'Activer la validation en deux étapes',
  pair: 'Associer une application',
  remove: 'Retirer cette application ?',
}

export function CloudSecurity({ email, onEmail, onBusy, onSession, startSetup = false }) {
  const [step, setStep] = useState('list')
  const [devices, setDevices] = useState(null)
  const [target, setTarget] = useState(null)
  const [qr, setQr] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const factors = target ? devices.filter(device => device.id !== target.id) : devices
  const removing = step === 'remove' || step === 'disable'

  // Quitter la page pendant un échange laisserait une association sans suivi.
  useEffect(() => {
    onBusy(busy && step !== 'list')
    return () => onBusy(false)
  }, [busy, step, onBusy])

  function change(next, device = null) {
    setStep(next)
    setTarget(device)
    setQr('')
    setNotice('')
    setError('')
  }

  async function load(setup = false) {
    setBusy(true)
    setError('')
    try {
      const result = await portal.invoke('lister_appareils_cloud')
      if (!Array.isArray(result?.appareils)) throw 'Liste indisponible. Reconnectez-vous.'
      setDevices(result.appareils)
      // La lecture des facteurs a également actualisé le profil du compte.
      const profile = await portal.invoke('profil_cloud')
      if (profile?.profil?.email) onEmail(profile.profil.email)
      if (setup && result.appareils.length === 0) change('add')
    } catch (reason) {
      setError(typeof reason === 'string' ? reason : 'Liste indisponible. Réessayez.')
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    const timer = setTimeout(() => load(startSetup), 0)
    return () => clearTimeout(timer)
  }, [startSetup])

  // Effacer également la représentation du secret à l’expiration de l’association.
  useEffect(() => {
    if (step !== 'pair') return
    const timer = setTimeout(() => {
      change('list')
      setError('Association expirée. Recommencez avec un nouveau code QR.')
      portal.invoke('annuler_verification_cloud').catch(() => {})
    }, 600_000)
    return () => clearTimeout(timer)
  }, [step])

  async function run(command, args) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const result = await portal.invoke(command, args)
      if (import.meta.env.DEV && result?.demoAssociation) {
        change('pair')
      } else if (result?.association) {
        change('pair')
        setQr(result.association)
      } else if (result === 'modification_incertaine') {
        setError('Le changement n’a pas pu être confirmé. Vérifiez votre nouveau mot de passe avant de réessayer.')
      } else if (typeof result === 'string') {
        change('list')
        onSession(result)
        if (result.startsWith('connecte')) {
          if (command === 'retirer_appareil_cloud') setNotice('Application retirée.')
          if (command === 'modifier_mot_de_passe_cloud') setNotice('Mot de passe Cloud modifié.')
          if (command === 'desactiver_validation_cloud') setNotice('Validation en deux étapes désactivée.')
          if (command === 'activer_appareil_cloud') setNotice('Validation en deux étapes activée.')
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
      return run('activer_appareil_cloud', { code })
    }
    const motDePasseCloud = elements.cloudPassword.value
    const problem = cloudPasswordError(motDePasseCloud, false)
    if (problem) {
      setError(problem)
      elements.cloudPassword.focus()
      return
    }
    const nouveauMotDePasse = elements.newPassword?.value
    if (step === 'password') {
      const invalid = cloudPasswordError(nouveauMotDePasse, true)
      if (invalid || nouveauMotDePasse === motDePasseCloud) {
        setError(invalid || 'Choisissez un mot de passe différent du mot de passe actuel.')
        elements.newPassword.focus()
        return
      }
      if (nouveauMotDePasse !== elements.confirmPassword.value) {
        setError('Les deux mots de passe ne correspondent pas.')
        elements.confirmPassword.focus()
        return
      }
      elements.newPassword.value = ''
      elements.confirmPassword.value = ''
    }
    const proof = { motDePasseCloud, facteur: elements.facteur?.value, code }
    elements.cloudPassword.value = ''
    if (elements.code) elements.code.value = ''
    if (step === 'add') run('associer_appareil_cloud', { motDePasseCloud })
    else if (step === 'password') run('modifier_mot_de_passe_cloud', { ...proof, nouveauMotDePasse })
    else if (step === 'disable') run('desactiver_validation_cloud', proof)
    else run('retirer_appareil_cloud', { appareil: target.id, ...proof })
  }

  if (step === 'address') {
    return <CloudAddressChange email={email} busy={busy} setBusy={setBusy} onFinish={address => {
      change('list')
      if (address) {
        onEmail(address)
        setNotice('Adresse e-mail modifiée.')
      }
    }} />
  }

  if (step === 'list') {
    return (
      <section className="portal-card portal-security">
        <CloudSecuritySummary email={email} devices={devices} busy={busy} onChange={change} onRetry={() => load(startSetup)} />
        {error && <p className="auth-error" role="alert">{error}</p>}
        {notice && <p className="cloud-notice" role="status">{notice}</p>}
      </section>
    )
  }

  return (
    <section className="portal-card portal-security">
      <div className="auth-heading">
        <h2>{titles[step]}</h2>
        {step === 'password' && <span>Utilisez au moins 12 caractères. Votre mot de passe maître reste inchangé. Les autres appareils pourront vous demander de vous reconnecter.</span>}
        {step === 'disable' && <span>Votre mot de passe suffira pour vous connecter. La synchronisation utilisera un code par e-mail. La récupération du compte sera indisponible jusqu’à la réactivation.</span>}
        {step === 'add' && <span>Confirmez votre mot de passe Cloud. Utilisez une application d’authentification accessible même lorsque votre coffre Clave est fermé.</span>}
        {step === 'remove' && <span>Pour retirer « <bdi>{target.name}</bdi> », confirmez votre mot de passe Cloud et le code d’une autre application que vous gardez.</span>}
        {step === 'pair' && qr && <span>Scannez le code QR ou collez la clé de configuration dans votre application d’authentification externe.</span>}
        {import.meta.env.DEV && step === 'pair' && !qr && <span>Saisissez le code de démonstration 123456.</span>}
      </div>
      <form className="auth-form" key={step} onSubmit={submit} autoComplete="off" noValidate onChange={() => setError('')}>
        {step !== 'pair' && (
          <>
            <CloudPasswordField label="Mot de passe Cloud actuel" busy={busy} onError={setError} focus />
            {step === 'password' && <>
              <CloudPasswordField name="newPassword" label="Nouveau mot de passe Cloud" busy={busy} onError={setError} />
              <CloudPasswordField name="confirmPassword" label="Confirmer le nouveau mot de passe" busy={busy} onError={setError} />
            </>}
            {factors.length > 0 && <CloudCode devices={factors} busy={busy} focus={false} />}
          </>
        )}
        {step === 'pair' && (
          <div className="cloud-setup">
            {qr && <img className="cloud-qr" draggable="false" alt="Code QR d’association" src={`data:image/svg+xml;base64,${qr}`} />}
            <CloudSetupKey busy={busy} />
          </div>
        )}
        {step === 'pair' && <CloudCode label="Premier code à 6 chiffres" busy={busy} focus={false} />}
        {error && <p className="auth-error" role="alert">{error}</p>}
        <button type="submit" className={removing ? 'danger-button auth-submit' : 'primary-button auth-submit'} disabled={busy}>
          {busy ? 'Vérification…' : {
            pair: 'Activer l’application', remove: 'Confirmer le retrait', add: 'Obtenir le code QR et la clé',
            disable: 'Confirmer la désactivation', password: 'Enregistrer le mot de passe',
          }[step]}
        </button>
        <button type="button" className="text-button auth-link" disabled={busy} onClick={() => {
          if (step === 'pair') run('annuler_verification_cloud')
          else change('list')
        }}>Annuler</button>
      </form>
    </section>
  )
}
