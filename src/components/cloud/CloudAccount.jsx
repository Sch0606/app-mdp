import { DeleteCloudAccount } from './DeleteCloudAccount.jsx'
import { useEffect, useState } from 'react'
import { cloudPasswordError } from '../../lib/cloudPassword.js'
import { remainingResendSeconds, startResendDelay } from '../../lib/cloudResend.js'
import { cloudAccountNotices } from '../../lib/cloudSyncStatus.js'
import { portal } from '../../lib/cloudPortal.js'
import { PortalDevices } from '../../portail/PortalDevices.jsx'
import { PortalGate } from '../../portail/PortalGate.jsx'
import { PortalOverview } from '../../portail/PortalOverview.jsx'
import { PortalShell } from '../../portail/PortalShell.jsx'
import { PortalSync } from '../../portail/PortalSync.jsx'
import { CloudSecuritySummary } from './CloudSecuritySummary.jsx'
import { Segmented } from '../ui/index.js'
import { ArrowRight, Envelope, RefreshCw } from '../ui/icons.js'
import { CloudCode } from './CloudCode.jsx'
import { CloudPasswordField } from './CloudPasswordField.jsx'
import { CloudVerification } from './CloudVerification.jsx'
import { CloudSecurity } from './CloudSecurity.jsx'

const sessions = {
  connecte: ['Compte Cloud connecté', 'La session prendra fin en quittant Clave.'],
  connecte_a_renforcer: ['Compte Cloud connecté', 'Nous vous conseillons de renforcer votre mot de passe Cloud.'],
  connecte_persistant: ['Compte Cloud connecté', 'Votre session sera renouvelée au démarrage de Clave sur cet ordinateur.'],
  connecte_temporaire: ['Session temporaire', 'Le trousseau système est indisponible. Vous devrez vous reconnecter au prochain démarrage de Clave.'],
  connecte_nettoyage_en_attente: ['Session temporaire', 'Clave pourra mémoriser votre session sur cet ordinateur après le nettoyage du trousseau.'],
  en_attente: ['Connexion en attente', 'Clave réessaiera automatiquement de renouveler la session.'],
  reprise_bloquee: ['Reprise impossible', 'Vérifiez le trousseau système et relancez Clave, ou déconnectez ce compte de l’appareil.'],
  effacement_incomplet: ['Suppression à vérifier', cloudAccountNotices.effacement_incomplet],
}
const connected = (status) => Object.hasOwn(sessions, status)
const forms = [{ value: 'login', label: 'Connexion' }, { value: 'signup', label: 'Inscription' }]
const savedAccess = {
  enregistre: 'L’accès Clave a été enregistré dans votre coffre.',
  en_attente: 'Ouvrez votre coffre dans les 10 minutes pour y enregistrer l’accès Clave.',
  conserve: 'Un accès Clave existe déjà pour cette adresse. Il a été conservé.',
  indisponible: 'Compte créé. L’accès n’a pas pu être enregistré dans le coffre.',
}

export function CloudAccount({ onBack, themeToggle }) {
  const [status, setStatus] = useState('chargement')
  const [signup, setSignup] = useState(portal.standalone)
  const [email, setEmail] = useState('')
  const [emailError, setEmailError] = useState('')
  const [pendingCommand, setPendingCommand] = useState(null)
  const busy = pendingCommand !== null
  const signingOut = pendingCommand === 'deconnecter_cloud'
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [verification, setVerification] = useState(null)
  const [section, setSection] = useState('account')
  const [enrollment, setEnrollment] = useState(null)
  const security = section === 'security'
  // Changer d’onglet au clavier ne doit pas déplacer le focus dans le formulaire.
  const [tabbed, setTabbed] = useState(false)
  const [securityBusy, setSecurityBusy] = useState(false)
  const [revision, setRevision] = useState(0)
  const [emailSync, setEmailSync] = useState(false)
  const [sync, setSync] = useState('chargement')
  const [photo, setPhoto] = useState('')
  const [profile, setProfile] = useState('')
  const [resendSeconds, setResendSeconds] = useState(0)
  const waiting = resendSeconds > 0
  const verifying = status === 'confirmation'
  const signedIn = connected(status)
  const active = !portal.direct && signedIn && status.startsWith('connecte')
  const cleanupPending = status === 'deconnecte_nettoyage_en_attente'
  const browserNotice = portal.desktopUnavailable && (
    <p className="cloud-notice" role="status">
      Clave est inaccessible sur cet ordinateur. La connexion fonctionne uniquement dans ce navigateur.
    </p>
  )

  useEffect(() => {
    setSync('chargement')
    setEmailSync(false)
    if (!active || section === 'security' || section === 'devices' || verification) return
    let current = true
    portal.invoke('statut_cloud', { synchronisation: true }).then(value => {
      if (!current) return
      setSync(value)
      if (section === 'account' && ['actif', 'suspendu', 'pret'].includes(value)) {
        portal.invoke('lister_appareils_cloud').then(result => {
          if (current) setEmailSync(result?.appareils?.length === 0)
        }).catch(() => {})
      }
    }).catch(() => { if (current) setSync('indisponible') })
    return () => { current = false }
  }, [active, section, verification, status, revision])

  useEffect(() => {
    if (!active) {
      setPhoto('')
      setProfile('')
      return
    }
    let current = true
    let request = 0
    let retry
    async function readProfile(id, delay = 150) {
      try {
        const { profil } = await portal.invoke('profil_cloud')
        if (!current || request !== id) return
        setProfile(profil?.email || '')
        setPhoto(profil?.photo || '')
        // À la reconnexion, Clave peut encore charger la miniature locale.
        // Une chaîne vide confirme que ce compte n’a pas de photo.
        if (profil?.photo !== null) return
      } catch {
        if (!current || request !== id) return
      }
      if (delay <= 10000) retry = setTimeout(() => readProfile(id, delay * 2), delay)
    }
    function refreshProfile() {
      clearTimeout(retry)
      readProfile(++request)
    }
    refreshProfile()
    window.addEventListener('focus', refreshProfile)
    return () => {
      current = false
      clearTimeout(retry)
      window.removeEventListener('focus', refreshProfile)
    }
  }, [active, revision])

  // Le serveur reste responsable des quotas, même si la fenêtre est fermée.
  useEffect(() => {
    if (!verifying || !waiting) return
    const timer = setInterval(() => {
      setResendSeconds(remainingResendSeconds(email))
    }, 1000)
    return () => clearInterval(timer)
  }, [email, verifying, waiting])

  // Le bureau renouvelle sa propre session. Le portail direct vérifie le
  // cookie à l’ouverture, au retour sur l’onglet et lors d’une déconnexion.
  useEffect(() => {
    if (busy || (security && !portal.direct) || verification || (status !== 'chargement' && !signedIn)) return
    let current = true
    let checking = false
    async function readStatus() {
      if (checking) return
      checking = true
      try {
        const next = await portal.invoke('statut_cloud')
        if (current) {
          setStatus(next || 'non_configure')
          if (portal.direct) {
            if (!connected(next)) setSection('account')
            setRevision(value => value + 1)
          }
        }
      } catch {
        if (current) setStatus('indisponible')
      } finally {
        checking = false
      }
    }
    if (portal.direct && signedIn) {
      const unsubscribe = portal.onWebChange(readStatus)
      const checkVisible = () => { if (!document.hidden) readStatus() }
      const timer = setInterval(checkVisible, 15 * 60_000)
      document.addEventListener('visibilitychange', checkVisible)
      return () => {
        current = false
        clearInterval(timer)
        unsubscribe()
        document.removeEventListener('visibilitychange', checkVisible)
      }
    }
    const timer = signedIn ? setInterval(readStatus, 30000) : setTimeout(readStatus, 0)
    return () => {
      current = false
      if (signedIn) clearInterval(timer)
      else clearTimeout(timer)
    }
  }, [status, signedIn, busy, security, verification])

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
      }
      setStatus(next)
    }
  }

  function openSection(next) {
    if (next === section) return
    // Quitter la sécurité abandonne une association en cours, jamais la session.
    if (security && !portal.direct) portal.invoke('annuler_verification_cloud').catch(() => {})
    setEnrollment(null)
    setNotice('')
    setError('')
    setSection(next)
  }

  function changeForm(create) {
    setEnrollment(null)
    setStatus('deconnecte')
    setSignup(create)
    setEmailError('')
    setError('')
    setNotice('')
  }

  async function run(command, args) {
    if (busy || (command === 'renvoyer_code_cloud' && waiting)) return
    setPendingCommand(command)
    setError('')
    setNotice('')
    try {
      const reply = await portal.invoke(command, args)
      const next = reply?.inscription?.session ?? reply
      if (reply?.inscription) setNotice(savedAccess[reply.inscription.acces] || savedAccess.indisponible)
      if (command === 'statut_cloud') {
        setStatus(next || 'indisponible')
        if (!connected(next)) setSection('account')
        setRevision(value => value + 1)
        return
      }
      if (command === 'deconnecter_cloud') {
        if (next === 'deconnecte') setNotice(portal.direct ? 'Vous êtes déconnecté du portail.' : portal.standalone ? 'Session de test déconnectée.' : 'Compte déconnecté sur cet appareil.')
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
      if (next === 'confirmation') {
        if (command === 'creer_compte_cloud' || command === 'renvoyer_code_cloud') {
          startResendDelay(args.email)
        }
        setResendSeconds(remainingResendSeconds(args.email))
      }
      if (command === 'renvoyer_code_cloud') setNotice('Dès réception du nouveau code, utilisez-le à la place du précédent.')
      setSection('account')
      setEnrollment(command === 'confirmer_email_cloud' && connected(next) && next.startsWith('connecte') ? 'offer' : null)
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
    if (busy) return
    const address = event.currentTarget.elements.namedItem('email')
    if (address && !address.validity.valid) {
      setError('')
      setEmailError(address.value ? 'Vérifiez le format de votre adresse e-mail.' : 'Saisissez votre adresse e-mail.')
      address.focus()
      return
    }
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
      const save = signup && event.currentTarget.elements.enregistrer?.checked
      run(signup ? 'creer_compte_cloud' : 'connecter_cloud', {
        email: email.trim(), motDePasseCloud: value, ...(save && { enregistrer: true }),
      })
    }
  }

  function resend(event) {
    event.currentTarget.form.elements.namedItem('code').value = ''
    run('renvoyer_code_cloud', { email: email.trim() })
  }

  if (signedIn) {
    const web = portal.webProfile
    const accessible = active || Boolean(web)
    const syncStatus = web ? 'application' : sync
    const session = web
      ? ['Compte Cloud connecté', 'Vous restez connecté dans ce navigateur pendant 30 jours après votre dernière visite.']
      : sessions[status]
    return (
      <PortalShell photo={web?.photo || (active ? photo : '')}
        section={accessible ? section : 'account'} onSection={openSection} active={accessible} profile={web?.email || (active ? profile : '')}
        onRefresh={() => run('statut_cloud')} refreshing={pendingCommand === 'statut_cloud' || syncStatus === 'chargement'}
        locked={busy || securityBusy} signingOut={signingOut} onSignOut={() => run('deconnecter_cloud')}
        onBack={onBack} themeToggle={themeToggle} error={error}
      >
        {browserNotice}
        {notice && <p className="cloud-notice" role="status">{notice}</p>}
        {portal.standalone && (
          <p className="cloud-notice">Les modifications du compte sont réelles. Cet essai garde une session distincte de celle de l’application.</p>
        )}
        {import.meta.env.DEV && portal.isDemo && (
          <p className="cloud-notice">Démonstration avec des données fictives. Aucun e-mail ne sera envoyé. Utilisez le code 123456.</p>
        )}
        {web && security ? (
          <section className="portal-card portal-security">
            <CloudSecuritySummary email={web.email} devices={web.factors} />
            <p className="cloud-notice">Pour modifier ces réglages, ouvrez <strong>Mon profil › Compte › Gérer mon compte</strong> dans Clave, puis choisissez <strong>Sécurité du compte</strong>.</p>
          </section>
        ) : active && security ? (
          <CloudSecurity startSetup={enrollment === 'setup'} email={profile} onEmail={setProfile} onBusy={setSecurityBusy} onSession={next => {
            setStatus(next)
            if (!next.startsWith('connecte')) setSection('account')
          }} />
        ) : accessible && section === 'devices' ? <PortalDevices onSection={openSection} />
          : accessible && section === 'sync' ? <PortalSync sync={syncStatus} onSection={openSection} />
          : <PortalOverview emailSync={web ? !web.factors.length : emailSync} session={session} status={status} active={accessible} sync={syncStatus} onSection={openSection} locked={busy}
              offerSetup={active && enrollment === 'offer'} onSetup={accepted => {
                if (accepted) openSection('security')
                setEnrollment(accepted ? 'setup' : null)
              }} />}
        {active && section === 'account' && (
          <DeleteCloudAccount key={profile} email={profile} disabled={busy || securityBusy}
            invoke={(command, args) => portal.invoke(command, args)}
            onDeleted={result => {
              setStatus(result)
              setProfile('')
              setPhoto('')
              setNotice('Compte Cloud supprimé. Votre coffre local est conservé.')
            }} />
        )}
      </PortalShell>
    )
  }

  const unavailable = status === 'indisponible' || status === 'non_configure'
  return (
    <PortalGate onBack={onBack} busy={busy} themeToggle={themeToggle}>
      {browserNotice}
      {import.meta.env.DEV && portal.isDemo && (
        <p className="cloud-notice">Démonstration sans envoi d’e-mail. Utilisez des identifiants fictifs et le code 123456.</p>
      )}
      {verification ? (
        <CloudVerification initialEmail={email} loginDevices={verification.loginDevices} onFinish={finishVerification} />
      ) : status === 'chargement' ? (
        <p role="status">Vérification de la session Cloud…</p>
      ) : unavailable ? (
        <>
          <div className="auth-heading" role="status">
            <h1>Connexion indisponible</h1>
            <span>{status === 'non_configure' ? 'Le compte Cloud n’est pas configuré sur cet appareil.' : 'Impossible de vérifier la session. Réessayez dans un instant.'}</span>
          </div>
          {status === 'indisponible' && (
            <button type="button" className="secondary-button" onClick={() => setStatus('chargement')}>
              <RefreshCw size={17} /> Réessayer
            </button>
          )}
        </>
      ) : (
        <>
          <div className="auth-heading">
            {verifying && <div className="cloud-code-symbol" aria-hidden="true"><Envelope size={28} /></div>}
            <h1>{verifying ? 'Confirmer votre adresse' : signup ? 'Créer un compte' : 'Se connecter'}</h1>
            <span>{verifying ? `Si votre adresse reste à confirmer, saisissez le dernier code reçu à ${email.trim()}. Sinon, choisissez « J’ai déjà un compte ».`
              : portal.direct ? signup
                ? 'Créez votre compte Clave Cloud. Vous recevrez un code de confirmation par e-mail.'
                : 'Accédez à votre compte Clave Cloud.'
              : portal.standalone ? signup
                ? 'Vous recevrez un code par e-mail. Une fois confirmé, votre compte Clave Cloud restera disponible après cet essai.'
                : 'Cette connexion à Clave Cloud est indépendante de la session de l’application.'
              : signup ? 'Synchronisez votre coffre entre vos ordinateurs.'
                : 'Accédez à Clave Cloud sur cet ordinateur.'}</span>
          </div>
          {!verifying && <Segmented semantics="tabs" size="lg" className="portal-tabs" ariaLabel="Compte Clave" items={forms}
            value={signup ? 'signup' : 'login'} onChange={next => {
              if (busy) return
              setTabbed(true)
              changeForm(next === 'signup')
            }} />}
          {cleanupPending && <>
            <p className="auth-error" role="alert">Déconnexion effectuée sur cet appareil. Le nettoyage du trousseau reste en attente et la révocation sur le serveur n’est pas confirmée. Vous pouvez vous reconnecter temporairement.</p>
            <button className="text-button" type="button" disabled={busy} onClick={() => run('deconnecter_cloud')}>
              {signingOut ? 'Nettoyage…' : 'Réessayer le nettoyage'}
            </button>
          </>}
          <form key={verifying ? 'verify' : signup ? 'signup' : 'login'} className={verifying ? 'auth-form cloud-challenge' : 'auth-form'}
            data-clave-signup={portal.direct && signup && !verifying ? '' : undefined}
            onSubmit={submit} noValidate autoComplete="off" aria-busy={busy}>
            {verifying ? (
              <CloudCode id="cloud-code" label="Code de confirmation à 6 chiffres" busy={busy} autoSubmit
                onEdit={() => setError('')} describedBy={error ? 'cloud-error' : undefined} />
            ) : (
              <>
                <label htmlFor="cloud-email">Adresse e-mail</label>
                <div className="input-with-action">
                  <Envelope size={18} />
                  <input type="email" id="cloud-email" name="email" value={email} placeholder="vous@exemple.fr"
                    onChange={event => { setEmail(event.target.value); setEmailError(''); setError('') }}
                    aria-invalid={Boolean(emailError)} aria-describedby={emailError ? 'cloud-email-error' : undefined}
                    autoComplete="off" autoCapitalize="none" spellCheck="false" maxLength={254} required autoFocus={!tabbed} disabled={busy} />
                </div>
                {emailError && <p id="cloud-email-error" className="auth-error" role="alert">{emailError}</p>}
                <CloudPasswordField id="cloud-password" label="Mot de passe Cloud" busy={busy} onError={setError}
                  placeholder={signup ? '12 caractères minimum' : 'Votre mot de passe Cloud'}
                  describedBy={error ? 'cloud-error' : signup ? 'cloud-password-help' : undefined} />
                {signup && <p className="cloud-notice" id="cloud-password-help">Utilisez au moins 12 caractères. Choisissez un mot de passe différent de votre mot de passe maître.</p>}
                {signup && (portal.direct ? (
                  <div className="portal-save-access">
                    <span><strong>Enregistrer cet accès dans Clave</strong>
                      <small>L’extension Clave peut vous le proposer à l’inscription. Sans extension, commencez depuis <strong>Mon profil › Compte › Se connecter dans le navigateur</strong> ou « Compte Cloud » dans Clave.</small>
                    </span>
                  </div>
                ) : (
                  <label className="portal-save-access">
                    <input type="checkbox" name="enregistrer" aria-label="Enregistrer cet accès dans Clave" aria-describedby="cloud-save-help" disabled={busy} />
                    <span>Enregistrer cet accès dans Clave
                      <small id="cloud-save-help">Après confirmation de votre adresse, Clave ajoutera votre e-mail et votre mot de passe Cloud au coffre.</small>
                    </span>
                  </label>
                ))}
              </>
            )}
            {status === 'expire' && <p role="status" className="cloud-notice">Session expirée. Reconnectez-vous.</p>}
            {status === 'deconnecte_localement' && <p role="alert" className="auth-error">Session effacée sur cet appareil. La révocation sur le serveur n’a pas pu être confirmée.</p>}
            {error && <p id="cloud-error" className="auth-error" role="alert">{error}</p>}
            {notice && <p className="cloud-notice" role="status">{notice}</p>}
            {!verifying && (
              <button type="submit" className="primary-button auth-submit" disabled={busy}>
                {busy && !signingOut ? 'Vérification…' : signup ? 'Créer le compte' : 'Se connecter'}
                {!busy && <ArrowRight size={18} />}
              </button>
            )}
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
            {verifying && (
              <button type="button" className="text-button auth-link" disabled={busy} onClick={() => {
                if (signup) portal.invoke('annuler_verification_cloud').catch(() => {})
                changeForm(false)
              }}>
                J’ai déjà un compte
              </button>
            )}
          </form>
        </>
      )}
    </PortalGate>
  )
}
