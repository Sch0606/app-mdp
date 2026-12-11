import { buildCredentialCandidate, buildPendingCandidateModel, isCandidateFresh } from './autofill-core.js'

const API_BASE = 'http://127.0.0.1:32191/v1'
const PENDING_PREFIX = 'clavePending:'
const USERNAME_PREFIX = 'claveUsername:'

chrome.storage.session.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' })

const encoder = new TextEncoder()

function toHex(bytes) {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

export async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return toHex(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(message))))
}

function constantTimeEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || left.length !== right.length) return false
  let difference = 0
  for (let index = 0; index < left.length; index += 1) difference |= left.charCodeAt(index) ^ right.charCodeAt(index)
  return difference === 0
}

async function post(route, body, headers = {}) {
  let response
  try {
    response = await fetch(`${API_BASE}/${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body,
      cache: 'no-store',
    })
  } catch (_) {
    throw { code: 'offline', message: 'Lancez l’application Clave pour continuer.' }
  }
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw { code: data.code || 'request_failed', message: data.message || 'Clave ne peut pas répondre.' }
  return data
}

// Le jeton d’appairage ne quitte jamais l’extension. Le service local doit d’abord
// prouver qu’il le connaît (HMAC sur notre défi) : un programme qui aurait pris le
// port de Clave ne reçoit ni le jeton, ni aucun identifiant. Chaque requête est
// ensuite signée avec un défi à usage unique fourni par Clave.
async function callApi(route, payload = {}) {
  const { pairingToken = '' } = await chrome.storage.local.get('pairingToken')
  if (!pairingToken) throw { code: 'not_paired', message: 'Appairez d’abord l’extension avec Clave.' }

  const clientNonce = toHex(crypto.getRandomValues(new Uint8Array(24)))
  const hello = await post('hello', JSON.stringify({ clientNonce }))
  const serverNonce = typeof hello.serverNonce === 'string' ? hello.serverNonce : ''
  const expected = await hmacHex(pairingToken, `clave-server-v1|${clientNonce}|${serverNonce}`)
  if (!serverNonce || !constantTimeEqual(expected, hello.proof)) {
    throw { code: 'untrusted_server', message: 'Le service local ne prouve pas être Clave. Vérifiez l’appairage.' }
  }

  const body = JSON.stringify(payload)
  const signature = await hmacHex(pairingToken, `clave-client-v1|${serverNonce}|/v1/${route}|${body}`)
  return post(route, body, { 'X-Clave-Nonce': serverNonce, 'X-Clave-Auth': signature })
}

function pendingKey(sender) {
  const tabId = sender?.tab?.id
  if (!Number.isInteger(tabId)) throw { code: 'missing_tab', message: 'Onglet introuvable.' }
  return `${PENDING_PREFIX}${tabId}`
}

function usernameKey(sender) {
  return pendingKey(sender).replace(PENDING_PREFIX, USERNAME_PREFIX)
}

function canonicalOrigin(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' ? url.origin : null
  } catch (_) {
    return null
  }
}

// L’origine vient toujours de Chrome (expéditeur du message), jamais du contenu
// fourni par la page, et seules les pages HTTPS sont servies.
function senderOrigin(sender) {
  const origin = canonicalOrigin(sender?.origin || sender?.url || '')
  if (!origin) throw { code: 'insecure_origin', message: 'Clave ne remplit que les pages HTTPS.' }
  return origin
}

// Identifiants servis au cadre principal, ou à une iframe de même origine que lui.
function fillingOrigin(sender) {
  const origin = senderOrigin(sender)
  if (!sender?.frameId) return origin
  const topOrigin = canonicalOrigin(sender?.tab?.url || '')
  if (topOrigin !== origin) throw { code: 'cross_origin_frame', message: 'Clave ne remplit pas les cadres tiers.' }
  return origin
}

function withSenderOrigin(payload, sender) {
  return { ...(payload || {}), origin: fillingOrigin(sender) }
}

async function clearPending(key) {
  await chrome.storage.session.remove(key)
}

async function readPending(key) {
  const stored = await chrome.storage.session.get(key)
  const candidate = stored[key]
  if (!isCandidateFresh(candidate)) {
    if (candidate) await clearPending(key)
    return null
  }
  return candidate
}

async function handleMessage(message, sender) {
  if (message.type === 'stage-username') {
    const origin = senderOrigin(sender)
    const username = String(message.payload?.username || '').trim()
    const createdAt = Number(message.payload?.createdAt)
    if (!origin || !username || !isCandidateFresh({ createdAt }, Date.now(), 300_000)) {
      throw { code: 'invalid_username', message: 'Identifiant temporaire invalide.' }
    }
    await chrome.storage.session.set({ [usernameKey(sender)]: { origin, username, createdAt } })
    return { staged: true }
  }

  if (message.type === 'stage-candidate') {
    const key = usernameKey(sender)
    const stored = await chrome.storage.session.get(key)
    const remembered = stored[key]
    const origin = senderOrigin(sender)
    const rememberedUsername = remembered
      && isCandidateFresh(remembered, Date.now(), 300_000)
      && remembered.origin === origin
      ? remembered.username
      : ''
    const candidate = buildCredentialCandidate(
      origin,
      message.payload?.username || rememberedUsername,
      message.payload?.password,
      message.payload?.createdAt,
      message.payload?.previousPassword,
    )
    if (!candidate || !isCandidateFresh(candidate)) {
      throw { code: 'invalid_candidate', message: 'Identifiants temporaires invalides.' }
    }
    await chrome.storage.session.set({ [pendingKey(sender)]: candidate })
    await chrome.storage.session.remove(key)
    return { staged: true }
  }

  if (message.type === 'pending-candidate') {
    const key = pendingKey(sender)
    const candidate = await readPending(key)
    if (!candidate) return { pending: false }
    let action
    let label
    try {
      ;({ action, label } = await callApi('candidate-status', candidate))
    } catch (error) {
      // Compte introuvable ou ambigu : rien n’est proposé, et surtout pas un doublon.
      if (error?.code === 'invalid_candidate') {
        await clearPending(key)
        return { pending: false }
      }
      if (error?.code !== 'locked') throw error
      const lockedAction = candidate.previousPassword ? 'update' : 'save'
      return {
        pending: true,
        candidate: { ...buildPendingCandidateModel({ ...candidate, action: lockedAction }), locked: true },
      }
    }
    if (action === 'saved') {
      await clearPending(key)
      return { pending: false }
    }
    return { pending: true, candidate: buildPendingCandidateModel({ ...candidate, action, label }) }
  }

  if (message.type === 'save-pending-candidate') {
    const key = pendingKey(sender)
    const candidate = await readPending(key)
    if (!candidate) throw { code: 'expired', message: 'La proposition a expiré.' }
    const result = await callApi('save-candidate', candidate)
    await clearPending(key)
    return result
  }

  if (message.type === 'dismiss-pending-candidate') {
    await clearPending(pendingKey(sender))
    return { dismissed: true }
  }

  if (['status', 'focus'].includes(message.type)) {
    return callApi(message.type, {})
  }

  if (['matches', 'credential'].includes(message.type)) {
    return callApi(message.type, withSenderOrigin(message.payload, sender))
  }

  throw { code: 'unknown_message', message: 'Action Clave inconnue.' }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const supported = [
    'status',
    'matches',
    'credential',
    'focus',
    'stage-username',
    'stage-candidate',
    'pending-candidate',
    'save-pending-candidate',
    'dismiss-pending-candidate',
  ]
  if (!supported.includes(message?.type)) return false

  handleMessage(message, sender)
    .then((data) => sendResponse({ ok: true, data }))
    .catch((error) => sendResponse({
      ok: false,
      error: { code: error?.code || 'request_failed', message: error?.message || 'Clave ne peut pas répondre.' },
    }))
  return true
})
