import { useEffect, useState } from 'react'
import { cloudPasswordError } from '../../lib/cloudPassword.js'
import { remainingResendSeconds, startResendDelay } from '../../lib/cloudResend.js'
import { cloudAccountNotices } from '../../lib/cloudSyncStatus.js'
import { tauri } from '../../lib/tauri.js'
import { ArrowLeft, KeyRound, Lock, ShieldCheck, UserRound } from '../ui/icons.js'
import { CloudVerification } from './CloudVerification.jsx'
import { CloudSecurity } from './CloudSecurity.jsx'

const sessions = {
  connecte: ['Compte Cloud connecté', 'La session prendra fin en quittant Clave.'],
  connecte_a_renforcer: ['Compte Cloud connecté', 'Supabase recommande de renforcer votre mot de passe Cloud.'],
  connecte_persistant: ['Compte Cloud connecté', 'La session sera renouvelée au démarrage grâce au trousseau système.'],
  connecte_temporaire: ['Session temporaire', 'Compte Cloud connecté. Le trousseau système est indisponible. Vous devrez vous reconnecter après avoir quitté Clave.'],
  connecte_nettoyage_en_attente: ['Session temporaire', 'Compte Cloud connecté. Clave ne mémorisera pas cette session tant que le nettoyage du trousseau reste en attente.'],
  en_attente: ['Connexion en attente', 'Clave réessaiera automatiquement de renouveler la session.'],
  reprise_bloquee: ['Reprise impossible', 'Vérifiez le trousseau système et relancez Clave, ou déconnectez ce compte de l’appareil.'],
  effacement_incomplet: ['Suppression à vérifier', cloudAccountNotices.effacement_incomplet],
}
const connected = (status) => Object.hasOwn(sessions, status)
const syncNotices = {
  suspendu: 'Synchronisation en pause. Vous pouvez la reprendre dans Paramètres › Synchronisation.',
  reconnexion_requise: cloudAccountNotices.reconnexion_requise,
  facteur_requis: 'Une application d’authentification est requise pour récupérer votre compte et synchroniser le coffre. Ajoutez-la dans Sécurité du compte.',
  indisponible: cloudAccountNotices.indisponible,
  non_configure: 'Synchronisation indisponible sur cet ordinateur.',
}

export function CloudAccount({ onBack }) {
  const [status, setStatus] = useState('chargement')
  const [signup, setSignup] = useState(false)
  const [email, setEmail] = useState('')
  const [pendingCommand, setPendingCommand] = useState(null)
  const busy = pendingCommand !== null
  const signingOut = pendingCommand === 'deconnecter_cloud'
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [verification, setVerification] = useState(null)
  const [security, setSecurity] = useState(false)
  const [sync, setSync] = useState('chargement')
  const [justSignedIn, setJustSignedIn] = useState(false)
  const [resendSeconds, setResendSeconds] = useState(0)
  const waiting = resendSeconds > 0
  const verifying = status === 'confirmation'
  const signedIn = connected(status)
  const active = signedIn && status.startsWith('connecte')
  const ready = active && (sync === 'pret' || sync === 'actif')
  const cleanupPending = status === 'deconnecte_nettoyage_en_attente'

  useEffect(() => {
    setSync('chargement')
    if (!active || security || verification) return
    let current = true
    tauri.invoke('statut_cloud', { synchronisation: true }).then(value => {
      if (current) setSync(value)
    }).catch(() => { if (current) setSync('indisponible') })
    return () => { current = false }
  }, [active, security, verification, status])

  // Après une connexion réussie, revenir directement au mot de passe maître.
  // Une visite ultérieure du compte laisse les réglages accessibles.
  useEffect(() => {
    if (justSignedIn && ready && status === 'connecte_persistant') onBack(true)
  }, [justSignedIn, ready, status, onBack])

  // Le serveur reste responsable des quotas, même si la fenêtre est fermée.
  useEffect(() => {
    if (!verifying || !waiting) return
    const timer = setInterval(() => {
      setResendSeconds(remainingResendSeconds(email))
    }, 1000)
    return () => clearInterval(timer)
  }, [email, verifying, waiting])

  // Le renouvellement reste dans Rust, même hors de cet écran.
  useEffect(() => {
    if (busy || security || verification || (status !== 'chargement' && !signedIn)) return
    let current = true
    async function readStatus() {
      try {
        const next = await tauri.invoke('statut_cloud')
        if (current) setStatus(next || 'non_configure')
      } catch {
        if (current) setStatus('indisponible')
      }
    }
    const timer = signedIn ? setInterval(readStatus, 30000) : setTimeout(readStatus, 0)
    return () => {
      current = false
      if (signedIn) clearInterval(timer)
      else clearTimeout(timer)
    }
  }, [status, signedIn, busy, security, verification])

  function leave() {
    // L’accès hors ligne ne doit jamais attendre la réponse du serveur.
    if (verification || security || (busy && !signingOut)) tauri.invoke('annuler_verification_cloud').catch(() => {})
    onBack(ready && !busy)
  }

  function finishVerification(next) {
    setVerification(null)
    changeForm(false)
    if (next === 'mot_de_passe_modifie') {
      setNotice('Mot de passe Cloud modifié. Reconnectez-vous avec votre nouveau mot de passe.')
    } else if (next === 'revocation_incertaine') {
      setError('Mot de passe Cloud modifié. La déconnexion de tous les appareils n’a pas pu être confirmée.')
    } else if (next === 'modification_incertaine') {
      setError('Modification non confirmée. Essayez de vous connecter avec le nouveau mot de passe Cloud.')
    } else {
      if (connected(next)) {
        setEmail('')
        setJustSignedIn(true)
      }
      setStatus(next)
    }
  }

  function changeForm(create) {
    setStatus('deconnecte')
    setSignup(create)
    setError('')
    setNotice('')
  }

  async function run(command, args) {
    if (busy || (command === 'renvoyer_code_cloud' && waiting)) return
    if (command === 'deconnecter_cloud') setJustSignedIn(false)
    setPendingCommand(command)
    setError('')
    setNotice('')
    try {
      const next = await tauri.invoke(command, args)
      if (command === 'deconnecter_cloud') {
        if (next === 'deconnecte') setNotice('Compte déconnecté sur cet appareil.')
        else if (next === 'effacement_incomplet') setError('La reprise automatique reste possible. Vérifiez les autorisations du trousseau et du dossier de Clave, puis réessayez.')
        else if (next === 'deconnecte_nettoyage_en_attente') {
          if (cleanupPending) setNotice('Nettoyage toujours impossible. Déverrouillez le trousseau système et réessayez.')
        } else if (next !== 'deconnecte_localement') {
          setError('Déconnexion non confirmée. Réessayez dans un instant.')
          return
        }
      }
      if (next?.totp_connexion) {
        setVerification({ loginDevices: next.totp_connexion })
        return
      }
      setStatus(next)
      setJustSignedIn(connected(next) && ['connecter_cloud', 'confirmer_email_cloud'].includes(command))
      if (next === 'confirmation') {
        if (command === 'creer_compte_cloud' || command === 'renvoyer_code_cloud') {
          startResendDelay(args.email)
        }
        setResendSeconds(remainingResendSeconds(args.email))
      }
      if (command === 'renvoyer_code_cloud') setNotice('Dès réception du nouveau code, utilisez-le à la place du précédent.')
      if (connected(next)) {
        setEmail('')
        setSignup(false)
      }
    } catch (cause) {
      setError(typeof cause === 'string' ? cause : 'Impossible de joindre Clave Cloud.')
    } finally {
      setPendingCommand(null)
    }
  }

  function submit(event) {
    event.preventDefault()
    const field = event.currentTarget.elements.namedItem(verifying ? 'code' : 'cloudPassword')
    if (verifying && !field.validity.valid) {
      setNotice('')
      setError('Saisissez exactement 6 chiffres.')
      field.focus()
      return
    }
    const value = field.value
    if (!verifying) {
      const problem = cloudPasswordError(value, signup)
      if (problem) {
        setError(problem)
        field.focus()
        return
      }
    }
    field.value = ''
    if (verifying) {
      run('confirmer_email_cloud', { email: email.trim(), code: value })
    } else {
      run(signup ? 'creer_compte_cloud' : 'connecter_cloud', { email: email.trim(), motDePasseCloud: value })
    }
  }

  function pastePassword(event) {
    // Un champ HTML de type password retirerait silencieusement les sauts de ligne.
    if (/[\r\n]/.test(event.clipboardData.getData('text/plain'))) {
      event.preventDefault()
      event.currentTarget.value = ''
      setError('Le texte collé contient un saut de ligne. Vérifiez le mot de passe Cloud.')
    }
  }

  function editCode(event) {
    const field = event.currentTarget
    // Accepter la présentation « 482 731 » sans tronquer un code trop long.
    if (/^[0-9]{3} [0-9]{3}$/.test(field.value)) field.value = field.value.replace(' ', '')
    setError('')
  }

  function resend(event) {
    event.currentTarget.form.elements.namedItem('code').value = ''
    run('renvoyer_code_cloud', { email: email.trim() })
  }

  const unavailable = status === 'indisponible' || status === 'non_configure'
  return (
    <section className="auth-panel cloud-account">
      <button className="text-button cloud-back" type="button" onClick={leave}>
        <ArrowLeft size={16} aria-hidden="true" /> Retour au coffre local
      </button>
      {verification ? (
        <CloudVerification initialEmail={email} loginDevices={verification.loginDevices} onFinish={finishVerification} />
      ) : security && active ? (
        <CloudSecurity onBack={() => setSecurity(false)} onSession={next => {
          setStatus(next)
          if (!next.startsWith('connecte')) setSecurity(false)
        }} />
      ) : status === 'chargement' ? (
        <p role="status">Vérification de la session Cloud…</p>
      ) : unavailable ? (
        <div className="auth-heading">
          <h1>Clave Cloud</h1>
          <span>{status === 'non_configure' ? 'Le compte Cloud n’est pas configuré sur cet appareil.' : 'Session Cloud indisponible. Réessayez dans un instant.'}</span>
        </div>
      ) : signedIn ? (
        <>
          <div className="auth-heading" role="status">
            <p className="cloud-state"><Lock size={15} aria-hidden="true" /> Coffre local fermé</p>
            <h1>{sessions[status][0]}</h1>
            <span>{sessions[status][1]}</span>
          </div>
          <div className="auth-form">
            {active && (
              <div className="cloud-security">
                {syncNotices[sync] && <p className="cloud-notice" role="status">{syncNotices[sync]}</p>}
                <button type="button" className="secondary-button" disabled={busy} onClick={() => setSecurity(true)}>
                  <ShieldCheck size={16} aria-hidden="true" /> Sécurité du compte
                </button>
              </div>
            )}
            <button type="button" className="primary-button" onClick={leave}>Revenir au coffre</button>
            <button type="button" className="text-button auth-link" disabled={busy} onClick={() => run('deconnecter_cloud')}>
              {signingOut ? 'Déconnexion…' : 'Se déconnecter sur cet appareil'}
            </button>
            {error && <p className="auth-error" role="alert">{error}</p>}
          </div>
        </>
      ) : (
        <>
          <div className="auth-heading">
            <p className="cloud-state"><UserRound size={15} aria-hidden="true" /> Clave Cloud</p>
            <h1>{verifying ? 'Confirmer votre adresse' : signup ? 'Créer un compte' : 'Se connecter'}</h1>
            <span>{verifying ? `Si votre adresse reste à confirmer, saisissez le dernier code reçu à ${email.trim()}. Sinon, choisissez « J’ai déjà un compte ».`
              : signup ? 'Choisissez au moins 12 caractères. Utilisez un mot de passe différent de votre mot de passe maître.'
                : 'Vous déverrouillerez le coffre séparément. Clave mémorise votre session si le trousseau système est disponible.'}</span>
          </div>
          {cleanupPending && <>
            <p className="auth-error" role="alert">Déconnexion effectuée sur cet appareil. Le nettoyage du trousseau reste en attente et la révocation sur le serveur n’est pas confirmée. Vous pouvez vous reconnecter temporairement.</p>
            <button className="text-button" type="button" disabled={busy} onClick={() => run('deconnecter_cloud')}>
              {signingOut ? 'Nettoyage…' : 'Réessayer le nettoyage'}
            </button>
          </>}
          <form key={verifying ? 'verify' : signup ? 'signup' : 'login'} className="auth-form" onSubmit={submit} noValidate={verifying} autoComplete="off">
            {verifying ? (
              <>
                <label htmlFor="cloud-code">Code de confirmation à 6 chiffres</label>
                <div className="input-with-action">
                  <KeyRound size={18} aria-hidden="true" />
                  <input
                    id="cloud-code" name="code" className="cloud-code" type="text"
                    autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}"
                    onChange={editCode} aria-describedby={error ? 'cloud-error' : undefined}
                    autoFocus required disabled={busy}
                  />
                </div>
              </>
            ) : (
              <>
                <label htmlFor="cloud-email">Adresse e-mail</label>
                <div className="input-with-action">
                  <UserRound size={18} aria-hidden="true" />
                  <input type="email" id="cloud-email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="off" autoCapitalize="none" spellCheck="false" maxLength={254} required autoFocus disabled={busy} />
                </div>
                <label htmlFor="cloud-password">Mot de passe Cloud</label>
                <div className="input-with-action">
                  <KeyRound size={18} aria-hidden="true" />
                  <input
                    id="cloud-password" type="password" name="cloudPassword" autoComplete="off"
                    onPaste={pastePassword} onChange={() => setError('')}
                    aria-describedby={error ? 'cloud-error' : undefined} required disabled={busy}
                  />
                </div>
              </>
            )}
            {status === 'expire' && <p role="status" className="cloud-notice">Session expirée. Reconnectez-vous.</p>}
            {status === 'deconnecte_localement' && <p role="alert" className="auth-error">Session effacée sur cet appareil. La révocation sur le serveur n’a pas pu être confirmée.</p>}
            {error && <p id="cloud-error" className="auth-error" role="alert">{error}</p>}
            {notice && <p className="cloud-notice" role="status">{notice}</p>}
            <button type="submit" className="primary-button auth-submit" disabled={busy}>
              {busy && !signingOut ? 'Vérification…' : verifying ? 'Confirmer le code' : signup ? 'Créer le compte' : 'Se connecter'}
            </button>
            {!signup && !verifying && (
              <button type="button" className="text-button auth-link" disabled={busy} onClick={() => setVerification({})}>
                Mot de passe Cloud oublié ?
              </button>
            )}
            {verifying && (
              <button className="text-button auth-link" type="button" disabled={busy || waiting} onClick={resend} aria-label="Renvoyer le code">
                Renvoyer le code{waiting && ` (${resendSeconds} s)`}
              </button>
            )}
            <button type="button" className="text-button auth-link" disabled={busy} onClick={() => changeForm(!signup && !verifying)}>
              {signup || verifying ? 'J’ai déjà un compte' : 'Créer un compte Cloud'}
            </button>
          </form>
        </>
      )}
    </section>
  )
}
