import { savePairing } from './pairing.js'

const tokenInput = document.querySelector('#token')
const status = document.querySelector('#status')

// Ne jamais réafficher le code déjà stocké.
const secureStorage = chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
  .then(() => true, () => false)

document.querySelector('#save').addEventListener('click', async () => {
  const pairingToken = tokenInput.value.trim()
  if (!await secureStorage || !/^[a-zA-Z0-9]{48}$/.test(pairingToken)) {
    status.className = 'error'
    status.textContent = 'Collez le code affiché dans Clave.'
    return
  }
  tokenInput.value = ''
  try {
    await savePairing(pairingToken)
  } catch {
    status.className = 'error'
    status.textContent = 'Impossible d’enregistrer l’appairage dans ce navigateur.'
    return
  }
  const response = await chrome.runtime.sendMessage({ type: 'status' })
  status.className = response?.ok ? 'success' : 'error'
  status.textContent = response?.ok ? 'Extension connectée à Clave.' : (response?.error?.message || 'Connexion impossible.')
})
