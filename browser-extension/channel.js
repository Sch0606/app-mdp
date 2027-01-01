// Même format que src-tauri/src/autofill/channel.rs. Chaque défi n’est utilisé
// qu’une fois et les deux directions ont des clés de chiffrement distinctes.
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })

async function derive(token, challenge, direction, usage) {
  const raw = typeof token === 'string' ? encoder.encode(token) : null
  try {
    const material = raw ? await crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey']) : token
    return await crypto.subtle.deriveKey({
      name: 'HKDF',
      hash: 'SHA-256',
      salt: encoder.encode(challenge),
      info: encoder.encode(`clave-autofill-v2|${direction}`),
    }, material, { name: 'AES-GCM', length: 256 }, false, [usage])
  } finally {
    raw?.fill(0)
  }
}

export async function sealRequest(token, challenge, route, payload) {
  const key = await derive(token, challenge, 'request', 'encrypt')
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const data = encoder.encode(JSON.stringify(payload))
  try {
    if (data.length > 8192) throw { code: 'too_large', message: 'Données trop volumineuses.' }
    const ciphertext = await crypto.subtle.encrypt({
      name: 'AES-GCM', iv, additionalData: encoder.encode(route),
    }, key, data)
    return JSON.stringify({ sealed: btoa(String.fromCharCode(...iv, ...new Uint8Array(ciphertext))) })
  } finally {
    data.fill(0)
  }
}

export async function openResponse(token, challenge, route, envelope) {
  try {
    const sealed = envelope?.sealed
    if (typeof sealed !== 'string' || sealed.length > 4 * 1024 * 1024) throw new Error()
    const bytes = Uint8Array.from(atob(sealed), (c) => c.charCodeAt(0))
    if (bytes.length < 28) throw new Error()
    const key = await derive(token, challenge, 'response', 'decrypt')
    const data = await crypto.subtle.decrypt({
      name: 'AES-GCM', iv: bytes.subarray(0, 12), additionalData: encoder.encode(route),
    }, key, bytes.subarray(12))
    try {
      return JSON.parse(decoder.decode(data))
    } finally {
      new Uint8Array(data).fill(0)
    }
  } catch {
    throw { code: 'untrusted_server', message: 'La réponse chiffrée de Clave est invalide.' }
  }
}
