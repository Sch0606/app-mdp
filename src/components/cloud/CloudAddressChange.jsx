import { useState } from 'react'
import { portal } from '../../lib/cloudPortal.js'
import { Envelope } from '../ui/icons.js'
import { CloudCode } from './CloudCode.jsx'

export function CloudAddressChange({ email, busy, setBusy, onFinish }) {
  const [next, setNext] = useState('')
  const [stage, setStage] = useState('address')
  const [error, setError] = useState('')
  const entering = stage === 'address'
  const current = stage === 'current'

  async function submit(event) {
    event.preventDefault()
    if (busy) return
    const { elements } = event.currentTarget
    const address = elements.email?.value.trim().toLowerCase()
    const code = elements.code?.value
    if (entering && (!elements.email.validity.valid || !address.split('@')[1]?.includes('.') || address === email.toLowerCase())) {
      setError('Saisissez une adresse e-mail valide et différente de l’adresse actuelle.')
      elements.email.focus()
      return
    }
    if (!entering && !/^\d{6}$/.test(code)) {
      setError('Saisissez les 6 chiffres du code reçu par e-mail.')
      elements.code.focus()
      return
    }
    if (elements.code) elements.code.value = ''
    setBusy(true)
    setError('')
    try {
      const result = entering
        ? await portal.invoke('modifier_adresse_cloud', { email: address })
        : await portal.invoke('confirmer_adresse_cloud', { code })
      if (entering && result === 'code_adresse_actuelle') {
        setNext(address)
        setStage('current')
      } else if (current && result === 'code_nouvelle_adresse') {
        setStage('next')
      } else if (!entering && result?.adresse_modifiee?.email === next) {
        onFinish(next)
      } else {
        setError('Changement non confirmé. Vérifiez votre compte avant de recommencer.')
      }
    } catch (reason) {
      setError(typeof reason === 'string' ? reason : 'Modification impossible. Réessayez.')
    } finally {
      setBusy(false)
    }
  }

  async function cancel() {
    if (entering) return onFinish()
    setBusy(true)
    try {
      await portal.invoke('annuler_verification_cloud')
      onFinish()
    } catch {
      setError('Impossible de fermer la demande. Réessayez.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="portal-card portal-security">
      <div className="auth-heading">
        <h2>{entering ? 'Modifier l’adresse e-mail' : current ? 'Confirmer l’adresse actuelle' : 'Confirmer la nouvelle adresse'}</h2>
        {entering
          ? <span>Confirmez d’abord le code envoyé à <bdi>{email}</bdi>, puis celui envoyé à votre nouvelle adresse.</span>
          : <span>Saisissez le code envoyé à <bdi>{current ? email : next}</bdi>. Votre adresse restera inchangée jusqu’à la seconde confirmation.</span>}
      </div>
      <form className="auth-form" key={stage} onSubmit={submit} noValidate autoComplete="off" onChange={() => setError('')}>
        {entering ? <>
          <label htmlFor="next-email">Nouvelle adresse e-mail</label>
          <div className="input-with-action">
            <Envelope size={18} />
            <input id="next-email" name="email" type="email" autoFocus autoCapitalize="none" spellCheck="false"
              maxLength={254} required disabled={busy} placeholder="vous@exemple.fr" />
          </div>
        </> : <CloudCode label="Code à 6 chiffres reçu par e-mail" busy={busy} autoSubmit />}
        {error && <p className="auth-error" role="alert">{error}</p>}
        {entering && (
          <button type="submit" className="primary-button auth-submit" disabled={busy}>
            {busy ? 'Vérification…' : 'Envoyer les codes'}
          </button>
        )}
        <button type="button" className="text-button auth-link" disabled={busy} onClick={cancel}>Annuler</button>
      </form>
    </section>
  )
}
