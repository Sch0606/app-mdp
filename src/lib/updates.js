import { errorMessage } from './tauri.js'

const LAST_VERSION = 'clave-last-version'
const UPDATE_NOTES = 'clave-update-notes'

function notesText(value) {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  // Les anciens manifestes ne contenaient que cette invitation générique.
  return /^Consultez les notes de version pour conna[iî]tre les changements\.?$/i.test(text) ? '' : text
}

export function isUpgrade(previous, current) {
  const parse = (value) => /^(\d+\.\d+\.\d+)(?:-([\w.-]+))?(?:\+[\w.-]+)?$/.exec(value)
  const from = parse(previous)
  const to = parse(current)
  if (!from || !to) return false
  const compare = (a, b) => a.localeCompare(b, 'en', { numeric: true })
  const difference = compare(to[1], from[1])
  if (difference) return difference > 0
  return Boolean(from[2] && (!to[2] || compare(to[2], from[2]) > 0))
}

export function markReleaseSeen(version) {
  try { localStorage.setItem(LAST_VERSION, version) } catch { /* Stockage indisponible. */ }
}

// Sous Windows, le processus peut s’arrêter dans downloadAndInstall, avant son retour.
export function rememberUpdate(update) {
  try {
    if (update) {
      const notes = notesText(update.body) || notesText(update.rawJson?.notes)
      localStorage.setItem(UPDATE_NOTES, JSON.stringify({ version: update.version, notes }))
    } else {
      localStorage.removeItem(UPDATE_NOTES)
    }
  } catch { /* Les notes embarquées restent disponibles. */ }
}

export function installedRelease(version, configured, bundledNotes, archive = {}) {
  let previous, cached
  try {
    previous = localStorage.getItem(LAST_VERSION)
    cached = JSON.parse(localStorage.getItem(UPDATE_NOTES))
  } catch { /* Ignorer les anciennes données illisibles. */ }
  const notes = notesText(bundledNotes) || notesText(archive[version])
    || (cached?.version === version ? notesText(cached.notes) : '')
  // Avant la 0.4.2, aucun numéro n’était mémorisé. Seul un coffre existant
  // reçoit alors tout l’historique, du plus récent au plus ancien.
  const history = Object.entries(archive)
    .filter(([number, text]) => isUpgrade(number, version) && notesText(text))
    .sort(([a], [b]) => b.localeCompare(a, 'en', { numeric: true }))
    .map(([number, text]) => ({
      version: number,
      notes: notesText(text),
      unread: previous ? isUpgrade(previous, number) : configured,
    }))
  const unread = previous ? isUpgrade(previous, version) : Boolean(configured && (notes || history.length))
  if (!unread && !isUpgrade(version, previous)) markReleaseSeen(version)
  return { version, notes, unread, history }
}

// Traduit une erreur du module de mise à jour en message compréhensible.
export function updateErrorMessage(cause) {
  const message = errorMessage(cause, 'La recherche de mise à jour est indisponible pour le moment.')
  // Le réseau d’abord : l’adresse du manifeste (latest.json) figure aussi dans ces erreurs.
  if (/error sending request|dns|timed? ?out|connect|network|offline|unreachable|certificate|tls/i.test(message)) {
    return 'Le serveur de mise à jour est injoignable. Vérifiez la connexion à Internet puis réessayez.'
  }
  if (/404|not found|latest\.json|manifest|valid release json|release json.*remote/i.test(message)) {
    return 'Aucune mise à jour publiée pour le moment.'
  }
  return message
}
