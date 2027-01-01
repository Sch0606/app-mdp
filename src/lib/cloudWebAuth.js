import { AuthClient } from '@supabase/auth-js'
import { requestCaptcha, verificationFailed } from './cloudCaptcha.js'

const authUrl = 'https://bpedafhgfqaqunldmoxi.supabase.co/auth/v1'
const expired = 'Cette vérification a expiré. Revenez à la connexion.'
const unavailable = 'Impossible de joindre Clave Cloud. Réessayez dans un instant.'

function message(error) {
  if (error?.status === 429) return 'Trop de tentatives. Patientez avant de réessayer.'
  switch (error?.code) {
    case 'captcha_failed': return verificationFailed
    case 'invalid_credentials': return 'Adresse e-mail ou mot de passe Cloud incorrect.'
    case 'otp_expired':
    case 'mfa_verification_failed':
    case 'mfa_challenge_expired': return 'Code incorrect ou expiré. Réessayez.'
    case 'weak_password': return 'Choisissez un mot de passe Cloud plus robuste.'
    case 'same_password': return 'Choisissez un mot de passe différent de l’ancien.'
    case 'email_address_invalid': return 'Vérifiez votre adresse e-mail.'
    case 'signup_disabled': return 'La création de comptes est momentanément indisponible.'
    default: return unavailable
  }
}

async function data(request) {
  const result = await request
  if (result.error) throw message(result.error)
  return result.data
}

// Les onglets se partagent un cookie HttpOnly. Sérialiser la rotation du même
// jeton avant que le navigateur n'envoie sa nouvelle valeur à un autre onglet.
async function browserSession(action, refresh) {
  const send = async () => {
    const response = await fetch('/session', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
      referrerPolicy: 'origin', signal: AbortSignal.timeout(25000),
      headers: { 'Content-Type': 'application/json', 'X-Clave-Session': '1' },
      body: JSON.stringify({ action, refresh }),
    })
    if (!response.ok) throw unavailable
    return response.json()
  }
  return navigator.locks ? navigator.locks.request('clave-session-web', send) : send()
}

// Le client Supabase garde les étapes intermédiaires en mémoire. Seul le
// Worker renouvelle la session après la validation de tous les facteurs.
export function createWebAuth(key) {
  let client
  let account = null
  let pending
  let closed = false
  const changes = typeof BroadcastChannel === 'function' ? new BroadcastChannel('clave-session-web') : null

  function auth() {
    if (closed) throw expired
    if (!key) throw 'La connexion web est indisponible sur cette installation.'
    client ??= new AuthClient({
      url: authUrl, headers: { apikey: key },
      persistSession: false, autoRefreshToken: false, detectSessionInUrl: false,
      fetch: (url, options) => fetch(url, {
        ...options, credentials: 'omit', cache: 'no-store', redirect: 'error',
        referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(20000),
      }),
    })
    return client
  }

  async function end(scope = 'local') {
    const previous = client
    client = null
    pending = null
    account = null
    if (!previous) return true
    try {
      const { error } = await previous.signOut({ scope })
      return !error
    } catch {
      return false
    } finally {
      await previous.dispose()
    }
  }

  async function remember(session) {
    if (closed || !session?.refresh_token) throw expired
    const result = await browserSession('connecter', session.refresh_token)
    if (!result.account) throw expired
    account = result.account
    pending = null
    // Ne pas révoquer la session transférée au Worker.
    await client?.dispose()
    client = null
    if (!closed) changes?.postMessage('actualiser')
    return 'connecte'
  }

  async function checkSession(session, email, recovery = false) {
    try {
      if (!session?.user?.email || session.user.email.toLowerCase() !== email.toLowerCase()) throw expired
      const factors = await data(auth().mfa.listFactors())
      const devices = factors.totp.map(({ id, friendly_name }, index) => ({
        id, name: friendly_name || 'Application ' + (index + 1),
      }))
      if (devices.length) {
        pending = { step: recovery ? 'recovery' : 'login', devices, email, until: Date.now() + 600000 }
        return recovery ? { totp_recuperation: devices } : { totp_connexion: devices }
      }
      if (recovery || factors.all.some(factor => factor.status === 'verified')) {
        await end()
        if (recovery) return 'sans_facteur'
        throw 'Ce mode de vérification est indisponible sur le portail.'
      }
      return await remember(session)
    } catch (error) {
      await end()
      throw error
    }
  }

  async function invoke(command, { email, motDePasseCloud: password, code, facteur } = {}) {
    if (closed) throw expired
    if (command === 'statut_cloud') {
      account = (await browserSession('reprendre')).account
      return account ? 'connecte_persistant' : 'deconnecte'
    }
    if (command === 'deconnecter_cloud') {
      const { revoked } = await browserSession('fermer').catch(() => {
        throw 'Déconnexion impossible. Vérifiez votre connexion Internet et réessayez.'
      })
      account = null
      changes?.postMessage('actualiser')
      return revoked === false ? 'deconnecte_localement' : 'deconnecte'
    }
    if (command === 'annuler_verification_cloud') return await end() ? 'deconnecte' : 'deconnecte_localement'
    if (account) throw expired
    const options = { captchaToken: await requestCaptcha(command, 'web') }
    const api = auth()
    switch (command) {
      case 'connecter_cloud': {
        const result = await api.signInWithPassword({ email, password, options })
        if (result.error?.code === 'email_not_confirmed') return 'confirmation'
        if (result.error) throw message(result.error)
        return checkSession(result.data.session, email)
      }
      case 'creer_compte_cloud': {
        const result = await api.signUp({ email, password, options })
        if (result.error && result.error.code !== 'user_already_exists') throw message(result.error)
        return result.data.session ? checkSession(result.data.session, email) : 'confirmation'
      }
      case 'renvoyer_code_cloud':
        await data(api.resend({ type: 'signup', email, options }))
        return 'confirmation'
      case 'confirmer_email_cloud': {
        const result = await data(api.verifyOtp({ type: 'signup', email, token: code }))
        return checkSession(result.session, email)
      }
      case 'demander_recuperation_cloud':
        await data(api.resetPasswordForEmail(email, options))
        pending = { step: 'email', email, until: Date.now() + 3600000 }
        return 'code_recuperation'
      case 'verifier_recuperation_cloud': {
        if (pending?.step !== 'email' || Date.now() >= pending.until) throw expired
        const address = pending.email
        const result = await data(api.verifyOtp({ type: 'recovery', email: address, token: code }))
        return checkSession(result.session, address, true)
      }
      case 'verifier_totp_cloud': {
        const flow = pending
        if (!flow?.devices?.some(device => device.id === facteur) || Date.now() >= flow.until) throw expired
        await data(api.mfa.challengeAndVerify({ factorId: facteur, code }))
        const level = await data(api.mfa.getAuthenticatorAssuranceLevel())
        if (level.currentLevel !== 'aal2' || closed || pending !== flow || Date.now() >= flow.until) throw expired
        if (flow.step === 'recovery') {
          pending = { step: 'password', until: Date.now() + 300000 }
          return 'nouveau_mot_de_passe'
        }
        return remember((await data(api.getSession())).session)
      }
      case 'reinitialiser_mot_de_passe_cloud': {
        if (pending?.step !== 'password' || Date.now() >= pending.until) throw expired
        await data(api.updateUser({ password }))
        return await end('global') ? 'mot_de_passe_modifie' : 'revocation_incertaine'
      }
      default: throw 'Cette action nécessite l’application Clave.'
    }
  }

  return {
    get profile() { return account },
    subscribe(update) {
      changes?.addEventListener('message', update)
      return () => changes?.removeEventListener('message', update)
    },
    invoke,
    close() {
      closed = true
      changes?.close()
      if (client) void end()
    },
  }
}
