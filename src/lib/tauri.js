import { check as checkUpdate } from '@tauri-apps/plugin-updater'
import { relaunch } from '@tauri-apps/plugin-process'

function getTauri() {
  const api = window.__TAURI__
  if (!api?.core?.invoke) throw new Error('Clave doit être lancé depuis l’application de bureau.')
  return api
}

async function checkUpdater(options) {
  const api = getTauri()
  if (api.updater?.check) return api.updater.check(options)
  return checkUpdate(options)
}

export const tauri = {
  invoke(command, args) {
    return getTauri().core.invoke(command, args)
  },
  listen(eventName, handler) {
    const api = getTauri()
    if (!api.event?.listen) return Promise.resolve(() => {})
    return api.event.listen(eventName, handler)
  },
  get updater() {
    return {
      check: checkUpdater,
    }
  },
  openUrl(url) {
    // Seules les adresses web s’ouvrent : jamais file:, javascript: ni schéma d’application.
    if (!/^https?:\/\//i.test(String(url || ''))) return Promise.reject(new Error('Adresse non prise en charge.'))
    const api = getTauri()
    if (api.opener?.openUrl) return api.opener.openUrl(url)
    return api.core.invoke('plugin:opener|open_url', { url })
  },
  get process() {
    return getTauri().process ?? { relaunch }
  },
  get app() {
    return getTauri().app
  },
}

function extractErrorText(error) {
  if (!error) return ''
  if (typeof error === 'string') return error
  if (error instanceof Error) return error.message || String(error)
  if (typeof error === 'object') {
    return extractErrorText(error.message)
      || extractErrorText(error.error)
      || extractErrorText(error.reason)
      || ''
  }
  return String(error)
}

function isNativeDecryptionFailure(message) {
  return /\[decryptionFailed\]/i.test(message)
}

export function errorMessage(error, fallback = 'Une action n’a pas pu être terminée.') {
  const message = extractErrorText(error).trim()
  if (!message || isNativeDecryptionFailure(message) || /failed to decrypt data:.*HRESULT/i.test(message)) return fallback
  return message
}

export function unlockErrorMessage(error, fallback = 'Mot de passe incorrect.') {
  const message = extractErrorText(error).trim()
  if (isNativeDecryptionFailure(message) || /^Mot de passe(?: maître)? incorrect(?: ou fichier altéré)?\.?$/i.test(message)) {
    return 'Mot de passe incorrect.'
  }
  return errorMessage(message, fallback)
}
