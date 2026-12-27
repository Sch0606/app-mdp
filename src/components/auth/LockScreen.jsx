import { MIN_NEW_PASSWORD_LENGTH, validNewPassword } from '../../lib/security.js'
import { motion, useReducedMotion } from 'motion/react'
import { ArrowLeft, Eye, EyeOff, KeyRound, LifeBuoy, UserRound } from '../ui/icons.js'
import { CloudAccount } from '../cloud/CloudAccount.jsx'
import { useState } from 'react'
import { BiometricScanner } from './BiometricScanner.jsx'
import { AuroraBackdrop, Beam } from '../ui/index.js'
import { motionProps } from '../../motion/presets.js'
import { biometryMethodLabel } from '../../lib/biometry.js'

function AuthBrand({ children }) {
  return (
    <div className="auth-brand">
      <img className="auth-brand-mark" src="/clave.svg" alt="" />
      <span><strong>Clave</strong><small>Coffre chiffré local</small></span>
      {children}
    </div>
  )
}

// L'écran entier (aurore comprise) s'efface au déverrouillage : rien ne reste affiché
// derrière l'espace de travail.
function shellMotion(reduced) {
  return reduced
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 }, transition: { duration: 0.01 } }
    : { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0, scale: 1.015, transition: { duration: 0.22, ease: [0.4, 0, 1, 1] } }, transition: { duration: 0.32, ease: [0.22, 1, 0.36, 1] } }
}

export function LockScreen({ kitStatus, configured, recoveryAvailable, biometry, biometricState, busy, error, onPassword, onBiometry, onRecover, syncRequested, onSync }) {
  const reduced = useReducedMotion()
  const [password, setPassword] = useState('')
  const [visible, setVisible] = useState(false)
  const [recovering, setRecovering] = useState(false)
  const [cloud, setCloud] = useState(false)
  const [recovery, setRecovery] = useState({ key: '', next: '', confirm: '' })
  const [recoveryError, setRecoveryError] = useState('')
  const canUseBiometry = biometry?.isAvailable && biometry?.isEnabled
  const authMethod = biometryMethodLabel(biometry?.biometryType) || 'la biométrie'
  const verifying = busy || biometricState === 'scanning'

  const passwordValid = configured ? password.length > 0 : validNewPassword(password)

  function submit(event) {
    event.preventDefault()
    if (!passwordValid || busy) return
    setVisible(false)
    setPassword('')
    onPassword(password)
  }

  function submitRecovery(event) {
    event.preventDefault()
    if (busy || !validNewPassword(recovery.next)) return
    if (recovery.next !== recovery.confirm) {
      setRecoveryError('Les deux mots de passe ne correspondent pas.')
      return
    }
    setRecoveryError('')
    setRecovery({ key: '', next: '', confirm: '' })
    onRecover(recovery.key, recovery.next)
  }

  if (cloud) {
    return (
      <motion.main className="auth-shell" {...shellMotion(reduced)}>
        <AuroraBackdrop />
        <Beam active className="auth-beam">
          <CloudAccount onBack={() => setCloud(false)} onSync={() => { onSync(true); setCloud(false) }} />
        </Beam>
        <p className="auth-footnote">Le coffre local reste accessible hors ligne.</p>
      </motion.main>
    )
  }

  if (recovering) {
    return (
      <motion.main className="auth-shell" {...shellMotion(reduced)}>
        <AuroraBackdrop />
        <Beam active busy={verifying} className="auth-beam"><motion.section className="auth-panel" {...motionProps(reduced)}>
          <AuthBrand />
          <div className="auth-heading">
            <p>Kit de secours</p>
            <h1>Récupérer le coffre</h1>
            <span>Saisissez la clé de récupération de votre kit de secours (imprimé à la création du coffre), puis choisissez un mot de passe maître de {MIN_NEW_PASSWORD_LENGTH} caractères minimum.</span>
          </div>
          <form className="auth-form" id="recovery-form" onSubmit={submitRecovery}>
            <label htmlFor="recovery-key">Clé de récupération</label>
            <div className="input-with-action">
              <LifeBuoy size={18} aria-hidden="true" />
              <input id="recovery-key" type="password" className="recovery-key-input" value={recovery.key} onChange={(event) => setRecovery((current) => ({ ...current, key: event.target.value }))} placeholder="XXXX-XXXX-XXXX-XXXX-…" autoComplete="off" spellCheck="false" autoFocus />
            </div>
            <label htmlFor="recovery-new-password">Nouveau mot de passe maître</label>
            <div className="input-with-action">
              <KeyRound size={18} aria-hidden="true" />
              <input id="recovery-new-password" type="password" value={recovery.next} onChange={(event) => setRecovery((current) => ({ ...current, next: event.target.value }))} minLength={MIN_NEW_PASSWORD_LENGTH} autoComplete="new-password" />
            </div>
            <label htmlFor="recovery-confirm-password">Confirmer</label>
            <div className="input-with-action">
              <KeyRound size={18} aria-hidden="true" />
              <input id="recovery-confirm-password" type="password" value={recovery.confirm} onChange={(event) => setRecovery((current) => ({ ...current, confirm: event.target.value }))} minLength={MIN_NEW_PASSWORD_LENGTH} autoComplete="new-password" />
            </div>
            {(recoveryError || error) && <p className="auth-error" role="alert">{recoveryError || error}</p>}
            <button className="primary-button auth-submit" type="submit" disabled={busy || recovery.key.trim().length < 16 || !validNewPassword(recovery.next)}>
              {busy ? 'Vérification...' : 'Récupérer le coffre'}
            </button>
            <button className="text-button auth-link" id="cancel-recovery" type="button" onClick={() => { setRecovering(false); setRecoveryError(''); setRecovery({ key: '', next: '', confirm: '' }) }}><ArrowLeft size={15} /> Retour au mot de passe</button>
          </form>
        </motion.section></Beam>
        <p className="auth-footnote">Votre kit restera valable. Le coffre passera au format v5, incompatible avec les anciennes versions. Le déverrouillage rapide sera désactivé et l’extension devra être associée à nouveau.</p>
      </motion.main>
    )
  }

  return (
    <motion.main className="auth-shell" {...shellMotion(reduced)}>
        <AuroraBackdrop />
      <Beam active busy={verifying} className="auth-beam"><motion.section className="auth-panel" {...motionProps(reduced)}>
        <AuthBrand>
          <button type="button" className="text-button cloud-entry" disabled={verifying}
            onClick={() => { onSync(false); setPassword(''); setVisible(false); setCloud(true) }}>
            <UserRound size={15} aria-hidden="true" /> Compte Cloud
          </button>
        </AuthBrand>
        <div className="auth-heading">
          <h1>{configured ? 'Déverrouiller Clave' : syncRequested ? 'Protéger cet ordinateur' : 'Créer votre coffre'}</h1>
          {syncRequested && <p className="cloud-notice">{configured ? 'La synchronisation démarrera après le déverrouillage.' : 'Ce mot de passe protège la copie locale. Vous pourrez ensuite retrouver vos accès.'}
            {' '}<button className="text-button" type="button" disabled={verifying} onClick={() => onSync(false)}>Annuler la demande</button></p>}
          <span>{configured ? 'Saisissez votre mot de passe maître pour retrouver vos accès.' : `Choisissez un mot de passe maître unique d’au moins ${MIN_NEW_PASSWORD_LENGTH} caractères.`}</span>
        </div>

        {canUseBiometry && (
          <BiometricScanner state={biometricState} onActivate={onBiometry} message={error} methodLabel={authMethod} />
        )}

        {canUseBiometry && <div className="auth-divider"><span>ou utiliser votre mot de passe</span></div>}

        <form className="auth-form" onSubmit={submit}>
          <label htmlFor="master-password">Mot de passe maître</label>
          <div className="input-with-action">
            <KeyRound size={18} aria-hidden="true" />
            <input
              id="master-password"
              type={visible ? 'text' : 'password'}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete={configured ? 'current-password' : 'new-password'}
              minLength={configured ? 1 : MIN_NEW_PASSWORD_LENGTH}
              autoFocus={!canUseBiometry}
            />
            <button
              type="button"
              className="icon-button password-eye-button"
              aria-label={visible ? 'Masquer le mot de passe' : 'Afficher le mot de passe'}
              title={visible ? 'Masquer le mot de passe' : 'Afficher le mot de passe'}
              onClick={() => setVisible((value) => !value)}
            >
              {visible ? <EyeOff size={18} /> : <Eye size={18} />}
            </button>
          </div>
          {error && <p className="auth-error" role="alert">{error}</p>}
          <button className="primary-button auth-submit" type="submit" disabled={busy || !passwordValid}>
            {busy ? 'Vérification...' : configured ? 'Déverrouiller' : 'Créer le coffre'}
          </button>
          {kitStatus?.warning && <p role="alert">{kitStatus.warning}</p>}
          {kitStatus?.id && <p id="active-kit-id">Kit actif indiqué par le coffre · {kitStatus.id}</p>}
          {configured && recoveryAvailable && (
            <button className="text-button auth-link" id="forgot-password" type="button" onClick={() => { setPassword(''); setVisible(false); setRecovering(true) }}>Mot de passe oublié ?</button>
          )}
        </form>
      </motion.section></Beam>
      <p className="auth-footnote">Vos mots de passe restent sur cet appareil.</p>
    </motion.main>
  )
}
