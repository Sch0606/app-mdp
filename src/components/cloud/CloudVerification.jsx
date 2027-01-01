import { useEffect, useState } from 'react'
import { cloudPasswordError } from '../../lib/cloudPassword.js'
import { remainingResendSeconds, startResendDelay } from '../../lib/cloudResend.js'
import { portal } from '../../lib/cloudPortal.js'
import { Envelope, ShieldCheck } from '../ui/icons.js'
import { CloudCode } from './CloudCode.jsx'
import { CloudPasswordField } from './CloudPasswordField.jsx'

const screens = {
  address: ['Mot de passe oublié ?', 'Saisissez l’adresse de votre compte Cloud. Vous aurez aussi besoin d’une application d’authentification déjà associée.', 'Demander un code'],
  email: ['Vérifier l’e-mail', 'Si un compte correspond à cette adresse, utilisez le dernier code reçu. Il est valable une heure.'],
  totp: ['Vérifier votre identité', 'Vous avez 10 minutes pour saisir le code à 6 chiffres de votre application d’authentification.'],
  password: ['Nouveau mot de passe', 'Choisissez au moins 12 caractères dans les 5 minutes. Votre mot de passe maître restera inchangé.', 'Modifier le mot de passe Cloud'],
  unavailable: ['Récupération impossible', 'Aucun appareil vérifié n’est disponible. L’e-mail seul ne suffit pas. Si vous connaissez votre mot de passe Cloud, connectez-vous pour associer un appareil.'],
}

export function CloudVerification({ initialEmail, loginDevices, onFinish }) {
  const [email, setEmail] = useState(initialEmail)
  const [step, setStep] = useState(loginDevices ? 'totp' : 'address')
  const [devices, setDevices] = useState(loginDevices || [])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [seconds, setSeconds] = useState(() => remainingResendSeconds(initialEmail))
  const [title, description, submitLabel] = screens[step]
  const index = ['address', 'email', 'totp', 'password'].indexOf(step)
  const waiting = seconds > 0
  const challenge = step === 'totp' || step === 'email'

  useEffect(() => {
    if (!waiting) return
    const timer = setInterval(() => setSeconds(remainingResendSeconds(email)), 1000)
    return () => clearInterval(timer)
  }, [email, waiting])

  async function run(command, args) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const result = await portal.invoke(command, args)
      if (result === 'code_recuperation') {
        startResendDelay(email)
        setSeconds(remainingResendSeconds(email))
        setStep('email')
      } else if (result?.totp_recuperation) {
        setDevices(result.totp_recuperation)
        setStep('totp')
      } else if (result === 'nouveau_mot_de_passe') {
        setStep('password')
      } else if (result === 'sans_facteur') {
        setStep('unavailable')
      } else {
        onFinish(result)
      }
    } catch (reason) {
      setError(typeof reason === 'string' ? reason : 'Vérification indisponible. Réessayez.')
    } finally {
      setBusy(false)
    }
  }

  function send() {
    if (waiting) return
    run('demander_recuperation_cloud', { email: email.trim() })
  }

  function submit(event) {
    event.preventDefault()
    const { elements } = event.currentTarget
    if (step === 'address') return send()
    if (step === 'password') {
      const value = elements.cloudPassword.value
      const problem = cloudPasswordError(value, true)
      if (problem || value !== elements.confirmation.value) {
        setError(problem || 'Les deux mots de passe Cloud ne correspondent pas.')
        elements.confirmation.value = ''
        elements[problem ? 'cloudPassword' : 'confirmation'].focus()
        return
      }
      elements.cloudPassword.value = ''
      elements.confirmation.value = ''
      return run('reinitialiser_mot_de_passe_cloud', { motDePasseCloud: value })
    }
    const code = elements.code.value
    if (!/^[0-9]{6}$/.test(code)) {
      setError('Saisissez exactement 6 chiffres.')
      elements.code.focus()
      return
    }
    elements.code.value = ''
    if (step === 'email') run('verifier_recuperation_cloud', { code })
    else run('verifier_totp_cloud', { facteur: elements.facteur.value, code })
  }

  return (
    <>
      <div className="auth-heading">
        {challenge && <div className="cloud-code-symbol" aria-hidden="true">
          {step === 'email' ? <Envelope size={28} /> : <ShieldCheck size={30} />}
        </div>}
        {!loginDevices && <p className="cloud-state">
          {!challenge && <ShieldCheck size={16} aria-hidden="true" />} Clave Cloud{index >= 0 && ` · Étape ${index + 1} sur 4`}
        </p>}
        <h1>{title}</h1>
        <span>{step === 'totp' && devices.length === 1 && devices[0].name === 'Clave'
          ? 'Saisissez le code à 6 chiffres de votre fiche Clave sur l’ordinateur où votre coffre est déjà accessible.'
          : description}</span>
      </div>
      <form className={challenge ? 'auth-form cloud-challenge' : 'auth-form'} key={step} onSubmit={submit}
        autoComplete="off" noValidate={step !== 'address'} onChange={() => setError('')}>
        {step === 'address' && (
          <>
            <label htmlFor="cloud-recovery-email">Adresse e-mail</label>
            <div className="input-with-action">
              <Envelope size={18} />
              <input id="cloud-recovery-email" type="email" placeholder="vous@exemple.fr" autoComplete="off" autoCapitalize="none" spellCheck="false"
                value={email} onChange={event => {
                  setEmail(event.target.value)
                  setSeconds(remainingResendSeconds(event.target.value))
                }} required disabled={busy} maxLength={254} autoFocus />
            </div>
          </>
        )}
        {step === 'email' && <CloudCode label="Code e-mail à 6 chiffres" busy={busy} autoSubmit />}
        {step === 'totp' && <CloudCode label="Code de vérification" devices={devices} busy={busy} autoSubmit />}
        {step === 'password' && (
          <>
            <CloudPasswordField label="Nouveau mot de passe Cloud" busy={busy} onError={setError} focus />
            <CloudPasswordField label="Confirmer le mot de passe Cloud" name="confirmation" busy={busy} onError={setError} />
            <p className="cloud-notice">Clave demandera la déconnexion de tous les appareils. Vous devrez vous reconnecter.</p>
          </>
        )}
        {error && <p className="auth-error" role="alert">{error}</p>}
        {submitLabel && (
          <button className="primary-button auth-submit" disabled={busy || (step === 'address' && waiting)} type="submit">
            {busy ? 'Veuillez patienter…' : submitLabel}{step === 'address' && waiting && ` (${seconds} s)`}
          </button>
        )}
        {step === 'totp' && (
          <details className="cloud-help">
            <summary>Appareil perdu ?</summary>
            <p>Vérifiez les options de restauration de votre application d’authentification. Sans vos codes, le compte Cloud peut rester inaccessible. Le kit de secours sert uniquement au coffre local.</p>
          </details>
        )}
        {step === 'email' && (
          <button type="button" className="text-button auth-link" disabled={busy || waiting} aria-label="Renvoyer le code"
            onClick={event => { event.currentTarget.form.elements.code.value = ''; send() }}>
            Renvoyer le code{waiting && ` (${seconds} s)`}
          </button>
        )}
        <button type="button" className="text-button auth-link" disabled={busy} onClick={() => run('annuler_verification_cloud')}>Retour à la connexion</button>
      </form>
    </>
  )
}
