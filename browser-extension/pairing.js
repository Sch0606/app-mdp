// Le protocole v2 utilise le même code pour deux usages Web Crypto. On ne
// conserve que des clés non exportables, par clonage structuré dans IndexedDB.
async function importPairing(token) {
  if (!/^[a-zA-Z0-9]{48}$/.test(token)) throw new Error('Code d’appairage invalide.')
  const raw = new TextEncoder().encode(token)
  try {
    const signing = await crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
    const channel = await crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey'])
    return { signing, channel }
  } finally {
    raw.fill(0)
  }
}

function access(keys, replace = false) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('clave-pairing', 1)
    open.onupgradeneeded = () => open.result.createObjectStore('keys')
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      try {
        const tx = db.transaction('keys', keys ? 'readwrite' : 'readonly')
        const store = tx.objectStore('keys')
        const request = store.get('v2')
        let result
        request.onsuccess = () => {
          // La migration d’un ancien code ne doit jamais écraser un nouvel appairage.
          result = request.result
          if (keys && (replace || !result)) {
            store.put(keys, 'v2')
            result = keys
          }
        }
        tx.oncomplete = () => resolve(result)
        tx.onabort = () => reject(tx.error)
      } catch (error) {
        reject(error)
      } finally {
        db.close()
      }
    }
  })
}

export async function savePairing(token) {
  await access(await importPairing(token), true)
  await chrome.storage.local.remove('pairingToken')
  await chrome.storage.local.set({ pairingRevision: crypto.randomUUID() })
}

export async function loadPairing() {
  const { pairingToken } = await chrome.storage.local.get('pairingToken')
  if (!pairingToken) return access()
  const keys = await access(await importPairing(pairingToken))
  // Ne supprimer l’ancien code qu’après validation de la transaction.
  await chrome.storage.local.remove('pairingToken')
  return keys
}
