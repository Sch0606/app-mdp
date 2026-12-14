// Déchiffre l'accès partagé dans le navigateur. La clé vient du fragment de l'URL
// et n'est jamais envoyée au serveur. Copie de share-server/public/viewer.js.

const NONCE_LENGTH = 12
const KEY_LENGTH = 32

export function base64UrlToBytes(value) {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/')
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4)
  const binary = atob(padded)
  return Uint8Array.from(binary, (char) => char.charCodeAt(0))
}

export async function decryptPayload(ciphertext, keyText) {
  if (typeof keyText !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(keyText)) throw new Error('Clé invalide.')
  if (typeof ciphertext !== 'string' || ciphertext.length > 48 * 1024 || !/^[A-Za-z0-9_-]+$/.test(ciphertext)) throw new Error('Contenu invalide.')
  const data = base64UrlToBytes(ciphertext)
  if (data.length < NONCE_LENGTH + 16) throw new Error('Contenu invalide.')
  const keyBytes = base64UrlToBytes(keyText)
  if (keyBytes.length !== KEY_LENGTH) throw new Error('Clé invalide.')
  let key
  try {
    key = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['decrypt'])
  } finally {
    keyBytes.fill(0)
  }
  const plaintext = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: data.slice(0, NONCE_LENGTH) },
    key,
    data.slice(NONCE_LENGTH),
  )
  let payload
  try {
    payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(plaintext))
  } finally {
    new Uint8Array(plaintext).fill(0)
  }
  if (payload?.v !== 1) throw new Error('Version non prise en charge.')
  return payload
}

const FIELDS = [
  ['username', 'Identifiant', 'code'],
  ['password', 'Mot de passe', 'secret'],
  ['url', 'Site', 'code'],
  ['notes', 'Notes', 'pre'],
]

// Icônes au trait (même famille que celles de l'application), construites sans HTML inline.
const ICONS = {
  eye: ['M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12Z', 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z'],
  eyeOff: ['M3 3l18 18', 'M10.6 5.6A9.7 9.7 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a16 16 0 0 1-2.9 3.6', 'M6.4 6.9A15.6 15.6 0 0 0 2.5 12s3.5 6.5 9.5 6.5a9.3 9.3 0 0 0 4.4-1.1', 'M9.9 9.9a3 3 0 0 0 4.2 4.2'],
  copy: ['M9 9h10a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 19 21h-9a1.5 1.5 0 0 1-1.5-1.5V9Z', 'M5 15H4.5A1.5 1.5 0 0 1 3 13.5v-9A1.5 1.5 0 0 1 4.5 3h9A1.5 1.5 0 0 1 15 4.5V5'],
  check: ['M5 12.5l4.5 4.5L19 7.5'],
}

function icon(name) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  for (const [key, value] of Object.entries({ viewBox: '0 0 24 24', width: '17', height: '17', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) {
    svg.setAttribute(key, value)
  }
  for (const d of ICONS[name]) {
    const path = document.createElementNS(ns, 'path')
    path.setAttribute('d', d)
    svg.append(path)
  }
  return svg
}

function iconButton(name, label, onClick) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'icon-button'
  const set = (iconName, text) => {
    button.replaceChildren(icon(iconName))
    button.dataset.label = text
    button.setAttribute('aria-label', text)
  }
  set(name, label)
  button.addEventListener('click', () => onClick(button, set))
  return button
}

// Repli pour les navigateurs qui refusent l'API presse-papiers (contexte restreint, ancien navigateur).
async function copyText(value) {
  try {
    await navigator.clipboard.writeText(value)
    return
  } catch (_) {
    const area = document.createElement('textarea')
    area.value = value
    area.setAttribute('readonly', '')
    area.className = 'clipboard-fallback'
    document.body.append(area)
    area.select()
    const copied = document.execCommand('copy')
    area.remove()
    if (!copied) throw new Error('Copie refusée.')
  }
}

function renderSecret(payload) {
  document.getElementById('secret-title').textContent = payload.title || 'Accès partagé'
  const list = document.getElementById('secret-fields')
  list.replaceChildren()
  for (const [name, label, kind] of FIELDS) {
    const value = payload[name]
    if (!value) continue
    const term = document.createElement('dt')
    term.textContent = label
    const detail = document.createElement('dd')
    if (kind === 'pre') detail.className = 'multiline'
    const text = document.createElement(kind === 'pre' ? 'pre' : 'code')
    detail.append(text)

    if (kind === 'secret') {
      // Masqué par défaut : le destinataire peut être dans un lieu public.
      let visible = false
      const render = () => {
        text.textContent = visible ? value : '•'.repeat(Math.min(value.length, 16))
        text.classList.toggle('masked', !visible)
      }
      render()
      detail.append(iconButton('eye', 'Afficher', (_button, set) => {
        visible = !visible
        render()
        set(visible ? 'eyeOff' : 'eye', visible ? 'Masquer' : 'Afficher')
      }))
    } else {
      text.textContent = value
    }

    let reset
    detail.append(iconButton('copy', 'Copier', async (button, set) => {
      clearTimeout(reset)
      try {
        await copyText(value)
        set('check', 'Copié')
        button.classList.add('done')
      } catch (_) {
        set('copy', 'Copie impossible')
      }
      reset = setTimeout(() => {
        set('copy', 'Copier')
        button.classList.remove('done')
      }, 1600)
    }))
    list.append(term, detail)
  }
  document.getElementById('intro').hidden = true
  document.getElementById('secret').hidden = false
}

function fail(message) {
  document.getElementById('intro').hidden = true
  document.getElementById('secret').hidden = true
  document.getElementById('failure').hidden = false
  document.getElementById('failure-message').textContent = message
}

function start() {
  let key = location.hash.slice(1)
  const id = location.pathname.split('/').pop()
  // Retire la clé de la barre d'adresse et de l'historique dès le chargement.
  history.replaceState(null, '', location.pathname)
  if (!/^[A-Za-z0-9_-]{43}$/.test(key) || !/^[A-Za-z0-9_-]{22}$/.test(id)) {
    fail('Le lien est incomplet ou la clé de déchiffrement est invalide.')
    return
  }
  const controller = new AbortController()
  window.addEventListener('pagehide', () => {
    controller.abort()
    key = ''
    document.getElementById('secret-fields').replaceChildren()
    document.getElementById('secret-title').textContent = ''
    fail('Cette page a été fermée.')
  }, { once: true })
  const button = document.getElementById('reveal')
  button.addEventListener('click', async () => {
    button.disabled = true
    button.textContent = 'Ouverture…'
    try {
      const response = await fetch(`/api/secrets/${encodeURIComponent(id)}/reveal`, { signal: controller.signal, method: 'POST', redirect: 'error', cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) {
        fail(body.error || 'Ce lien a déjà été consulté ou a expiré.')
        return
      }
      const payload = await decryptPayload(body.ciphertext, key)
      if (!controller.signal.aborted) renderSecret(payload)
    } catch (_) {
      if (!controller.signal.aborted) fail('Le contenu n’a pas pu être déchiffré. Le lien est peut-être incomplet ou altéré.')
    } finally {
      key = ''
    }
  }, { once: true })
}

if (typeof document !== 'undefined') start()
