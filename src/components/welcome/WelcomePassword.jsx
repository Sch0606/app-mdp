import { useState } from 'react'
import { MIN_NEW_PASSWORD_LENGTH, validNewPassword } from '../../lib/security.js'
import { Eye, EyeOff, KeyRound } from '../ui/icons.js'
import { WelcomeFrame } from './WelcomeFrame.jsx'
import { WelcomeVisual } from './WelcomeVisual.jsx'

export function WelcomePassword({ total, busy, error, onPassword, onSkip }) {
  const [password, setPassword] = useState('')
  const [visible, setVisible] = useState(false)
  const valid = validNewPassword(password)

  function submit() {
    if (!valid) return
    setPassword('')
    setVisible(false)
    onPassword(password)
  }

  return (
    <WelcomeFrame busy={busy} progress={{ value: 1, total }} onSkip={onSkip} onSubmit={submit}
      footer={<button className="primary-button" type="submit" disabled={busy || !valid}>{busy ? 'Création…' : 'Créer le coffre'}</button>}>
      <div className="welcome-body">
        <div className="welcome-copy">
          <div className="auth-heading">
            <p>Étape 1 sur {total}</p>
            <h1>Créer votre coffre</h1>
            <span>Choisissez un mot de passe maître unique d’au moins {MIN_NEW_PASSWORD_LENGTH} caractères. Ce sera le seul à retenir.</span>
          </div>
          <div className="auth-form">
            <label htmlFor="master-password">Mot de passe maître</label>
            <div className="input-with-action">
              <KeyRound size={18} aria-hidden="true" />
              <input id="master-password" type={visible ? 'text' : 'password'} value={password} onChange={event => setPassword(event.target.value)} autoComplete="new-password" minLength={MIN_NEW_PASSWORD_LENGTH} disabled={busy} autoFocus />
              <button type="button" className="icon-button password-eye-button" aria-label={visible ? 'Masquer le mot de passe' : 'Afficher le mot de passe'} onClick={() => setVisible(value => !value)}>
                {visible ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
            {error && <p className="auth-error" role="alert">{error}</p>}
          </div>
        </div>
        <WelcomeVisual step="password" ready={valid} />
      </div>
    </WelcomeFrame>
  )
}
