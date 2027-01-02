import { buildCredentialCandidate, buildPendingCandidateModel, isCandidateFresh } from './autofill-core.js'

import { loadPairing } from './pairing.js'
import { openResponse, sealRequest } from './channel.js'

const API_BASE = 'http://127.0.0.1:32191/v2'
// À changer avec « version » dans manifest.json, à chaque modification de l’extension.
const CODE_VERSION = '0.6.5'
const PENDING_PREFIX = 'clavePending:'
const USERNAME_PREFIX = 'claveUsername:'

// Les scripts de contenu n’ont jamais besoin de lire le jeton ou les mots de passe en attente.
const storageReady = Promise.all([
  chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }),
  chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }),
  // Nettoyer les clés résiduelles sans lire les anciennes valeurs.
  chrome.storage.session.getKeys?.().then(keys =>
    chrome.storage.session.remove(keys.filter(key => key.startsWith(PENDING_PREFIX)))),
]).then(() => true, () => false)

// Clave met à jour le dossier de l’extension. Au redémarrage, le navigateur relit le
// manifeste mais peut garder l’ancien script en cache : un rechargement, une seule fois
// par version, met les deux d’accord. Le code d’appairage est conservé.
export async function reloadIfStale() {
  const version = chrome.runtime.getManifest?.().version
  if (!version || version === CODE_VERSION || !await storageReady) return false
  const { reloadedFor } = await chrome.storage.local.get('reloadedFor')
  if (reloadedFor === version) return false
  await chrome.storage.local.set({ reloadedFor: version })
  chrome.runtime.reload()
  return true
}
// L’écoute suffit à réveiller le script au démarrage du navigateur.
chrome.runtime.onStartup?.addListener(() => {})
reloadIfStale().catch(() => {})

chrome.tabs.onRemoved.addListener((tabId) => {
  clearPending(PENDING_PREFIX + tabId)
  chrome.storage.session.remove([`${PENDING_PREFIX}${tabId}`, `${USERNAME_PREFIX}${tabId}`]).catch(() => {})
})

const encoder = new TextEncoder()

function toHex(bytes) {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

export async function hmacHex(secret, message) {
  const key = typeof secret === 'string'
    ? await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
    : secret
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
      redirect: 'error',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(8_000),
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
  const pairing = await loadPairing().catch(() => {
    throw { code: 'storage', message: 'Stockage sécurisé indisponible.' }
  })
  if (!pairing) throw { code: 'not_paired', message: 'Appairez d’abord l’extension avec Clave.' }

  const clientNonce = toHex(crypto.getRandomValues(new Uint8Array(24)))
  const hello = await post('hello', JSON.stringify({ clientNonce }))
  const serverNonce = typeof hello.serverNonce === 'string' ? hello.serverNonce : ''
  const expected = await hmacHex(pairing.signing, `clave-server-v2|${clientNonce}|${serverNonce}`)
  if (!/^[a-zA-Z0-9]{48}$/.test(serverNonce) || !constantTimeEqual(expected, hello.proof)) {
    throw { code: 'untrusted_server', message: 'Le service local ne prouve pas être Clave. Vérifiez l’appairage.' }
  }

  const path = `/v2/${route}`
  const body = await sealRequest(pairing.channel, serverNonce, path, payload)
  const signature = await hmacHex(pairing.signing, `clave-client-v2|${serverNonce}|${path}|${body}`)
  const envelope = await post(route, body, { 'X-Clave-Nonce': serverNonce, 'X-Clave-Auth': signature })
  return openResponse(pairing.channel, serverNonce, path, envelope)
}

const VERIFICATION_POLL_MS = 700
// Un peu plus que la durée de l’invite dans Clave (deux minutes).
const VERIFICATION_LIMIT_MS = 130_000

// Clave demande le déverrouillage rapide ou le mot de passe maître dans ses propres
// fenêtres. L’extension ne reçoit que le résultat, jamais le secret.
async function verifyIdentity(origin) {
  let { state } = await callApi('verify', { origin })
  const deadline = Date.now() + VERIFICATION_LIMIT_MS
  while (state === 'pending' && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, VERIFICATION_POLL_MS))
    state = (await callApi('verification')).state
  }
  if (state !== 'verified') {
    throw { code: 'verification_refused', message: 'Vérification annulée ou expirée. Recommencez.' }
  }
}

async function requestCredential(payload) {
  try {
    return await callApi('credential', payload)
  } catch (error) {
    if (error?.code !== 'verification_required') throw error
  }
  await verifyIdentity(payload.origin)
  return callApi('credential', payload)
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

// Aucune persistance du secret, même dans chrome.storage.session.
// La suspension du worker détruit les propositions encore en mémoire.
const proposals = new Map()
const stages = new Map()
let monitor
let checking = false

function clearPending(key, expected) {
  const item = proposals.get(key)
  if (expected && item !== expected) return
  if (!expected) stages.delete(key)
  if (item) clearTimeout(item.timer)
  proposals.delete(key)
  if (!proposals.size) {
    clearInterval(monitor)
    monitor = undefined
  }
}

function revokeAll() {
  stages.clear()
  for (const key of proposals.keys()) clearPending(key)
}

chrome.storage.onChanged?.addListener((changes, area) => {
  if (area === 'local' && changes.pairingRevision) revokeAll()
})

async function verifiedSession() {
  try {
    const status = await callApi('status')
    if (status.enabled === true && status.unlocked === true && typeof status.session === 'string' && status.session) {
      return status.session
    }
    throw { code: 'locked', message: 'Déverrouillez Clave pour continuer.' }
  } catch (error) {
    revokeAll()
    throw error
  }
}

export async function checkProposals() {
  if (checking || !proposals.size) return
  checking = true
  const snapshot = [...proposals]
  try {
    const session = await verifiedSession()
    for (const [key, item] of snapshot) {
      if (item.session !== session || !isCandidateFresh(item.candidate)) clearPending(key, item)
    }
  } catch {
    // verifiedSession révoque toutes les propositions en cas d’échec.
  } finally {
    checking = false
  }
}

function current(key, item) {
  if (!item || proposals.get(key) !== item) return false
  if (isCandidateFresh(item.candidate)) return true
  clearPending(key, item)
  return false
}

async function handleMessage(message, sender) {
  if (!await storageReady) throw { code: 'storage', message: 'Stockage sécurisé indisponible.' }
  if (message.type === 'status' && sender.url === chrome.runtime.getURL('options.html')) return callApi('status')
  const origin = fillingOrigin(sender)
  if (message.type === 'stage-username') {
    const session = await verifiedSession()
    const username = String(message.payload?.username || '').trim()
    const createdAt = Number(message.payload?.createdAt)
    if (!origin || !username || !isCandidateFresh({ createdAt }, Date.now(), 300_000)) {
      throw { code: 'invalid_username', message: 'Identifiant temporaire invalide.' }
    }
    await chrome.storage.session.set({ [usernameKey(sender)]: { origin, username, createdAt, session } })
    return { staged: true }
  }

  if (message.type === 'stage-candidate') {
    const slot = pendingKey(sender)
    clearPending(slot)
    const id = crypto.randomUUID()
    stages.set(slot, id)
    const session = await verifiedSession()
    if (message.session !== session) throw { code: 'expired', message: 'Session expirée.' }
    const key = usernameKey(sender)
    const stored = await chrome.storage.session.get(key)
    const remembered = stored[key]
    const rememberedUsername = remembered
      && isCandidateFresh(remembered, Date.now(), 300_000)
      && remembered.origin === origin && remembered.session === session
      ? remembered.username
      : ''
    if (stages.get(slot) !== id) return { staged: false }
    const candidate = buildCredentialCandidate(
      origin,
      message.payload?.username || rememberedUsername,
      message.payload?.password,
      Number(message.payload?.createdAt),
      message.payload?.previousPassword,
    )
    if (!candidate || !isCandidateFresh(candidate)) {
      throw { code: 'invalid_candidate', message: 'Identifiants temporaires invalides.' }
    }
    await chrome.storage.session.remove(key)
    if (stages.get(slot) !== id) return { staged: false }
    stages.delete(slot)
    const item = { id, session, candidate: Object.freeze(candidate), displayed: false }
    item.timer = setTimeout(() => clearPending(slot, item), Math.max(0, candidate.createdAt + 120_000 - Date.now()))
    item.timer.unref?.()
    proposals.set(slot, item)
    if (!monitor) {
      monitor = setInterval(checkProposals, 2_000)
      monitor.unref?.()
    }
    return { staged: true, id }
  }

  if (['pending-candidate', 'save-pending-candidate', 'dismiss-pending-candidate'].includes(message.type)) {
    const key = pendingKey(sender)
    const item = proposals.get(key)
    const preview = message.type === 'pending-candidate'
    const expired = { code: 'expired', message: 'Cette proposition a expiré. Vérifiez le compte proposé.' }
    if (!current(key, item) || item.candidate.origin !== origin) {
      if (preview) return { pending: false }
      throw expired
    }
    if (!preview && (!item.displayed || message.id !== item.id)) throw expired
    if (message.type === 'dismiss-pending-candidate') {
      clearPending(key, item)
      return { dismissed: true }
    }
    // Avant la consommation : après un refus, la même proposition reste utilisable.
    if (!preview) await verifyIdentity(origin)
    if (await verifiedSession() !== item.session || !current(key, item)) {
      clearPending(key, item)
      if (preview) return { pending: false }
      throw expired
    }
    const payload = { ...item.candidate, session: item.session }
    if (!preview) {
      // Consommation atomique avant tout nouvel await.
      clearPending(key, item)
      return callApi('save-candidate', payload)
    }
    try {
      const { action, label } = await callApi('candidate-status', payload)
      if (!current(key, item)) return { pending: false }
      if (action === 'saved') {
        clearPending(key, item)
        return { pending: false }
      }
      item.displayed = true
      return { pending: true, id: item.id, candidate: buildPendingCandidateModel({ ...item.candidate, action, label }) }
    } catch (error) {
      clearPending(key, item)
      if (error?.code === 'invalid_candidate') return { pending: false }
      throw error
    }
  }

  if (['status', 'focus'].includes(message.type)) {
    return callApi(message.type, {})
  }

  if (message.type === 'matches') return callApi('matches', { ...(message.payload || {}), origin })
  if (message.type === 'credential') return requestCredential({ ...(message.payload || {}), origin })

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
