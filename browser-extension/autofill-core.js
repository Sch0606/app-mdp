function normalized(value) {
  return String(value || '').trim().toLowerCase()
}

function usernameScore(field) {
  if (!field.visible || !['text', 'email', 'tel', ''].includes(normalized(field.type))) return -1
  const autocomplete = normalized(field.autocomplete)
  const descriptor = normalized(`${field.name} ${field.id} ${field.placeholder}`)
  if (autocomplete === 'one-time-code' || autocomplete === 'new-password') return -1
  if (autocomplete === 'username' || autocomplete === 'email') return 100
  if (normalized(field.type) === 'email') return 80
  if (/user|login|email|e-mail|identifiant|compte/.test(descriptor)) return 60
  if (/search|recherche|filter|coupon|promo/.test(descriptor)) return -1
  return -1
}

function passwordScore(field) {
  if (!field.visible || normalized(field.type) !== 'password') return -1
  const autocomplete = normalized(field.autocomplete)
  if (autocomplete === 'new-password') return -1
  return autocomplete === 'current-password' ? 100 : 50
}

export function detectUsernameField(fields) {
  let bestIndex = -1
  let bestScore = -1
  fields.forEach((field, index) => {
    const score = usernameScore(field)
    if (score > bestScore) {
      bestScore = score
      bestIndex = index
    }
  })
  return bestIndex
}

export function detectLoginFields(fields) {
  let usernameIndex = -1
  let usernameBest = -1
  let passwordIndex = -1
  let passwordBest = -1

  fields.forEach((field, index) => {
    const nextPassword = passwordScore(field)
    if (nextPassword > passwordBest) {
      passwordBest = nextPassword
      passwordIndex = index
    }
    const nextUsername = usernameScore(field)
    if (nextUsername > usernameBest) {
      usernameBest = nextUsername
      usernameIndex = index
    }
  })

  if (passwordIndex < 0) return { usernameIndex: -1, passwordIndex: -1 }
  return { usernameIndex, passwordIndex }
}

function setInputValue(input, value, eventFactory) {
  if (!input) return
  const descriptor = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')
  if (descriptor?.set) descriptor.set.call(input, value)
  else input.value = value
  input.dispatchEvent(eventFactory('input'))
  input.dispatchEvent(eventFactory('change'))
}

export function fillCredential(usernameField, passwordField, credential, eventFactory = (type) => new Event(type, { bubbles: true })) {
  if (usernameField && credential.username) setInputValue(usernameField, credential.username, eventFactory)
  setInputValue(passwordField, credential.password, eventFactory)
}

export function buildSuggestionModel(accounts) {
  const items = Array.isArray(accounts) ? accounts : []
  return {
    title: items.length > 1 ? 'Choisir un compte' : 'Compte disponible',
    countLabel: `${items.length} compte${items.length > 1 ? 's' : ''}`,
    items,
    selectedIndex: -1,
  }
}

export function suggestionAnchor(usernameField, passwordField) {
  return passwordField || usernameField
}

export function shouldOfferSuggestion(interaction, accounts) {
  return interaction === 'click' && Array.isArray(accounts) && accounts.length > 0
}

export function isLoginAction(control) {
  const tagName = normalized(control?.tagName)
  const type = normalized(control?.type)
  const role = normalized(control?.role)
  if ((tagName === 'button' || tagName === 'input') && type === 'submit') return true
  const interactive = tagName === 'button'
    || tagName === 'a'
    || role === 'button'
    || (tagName === 'input' && ['button', 'image'].includes(type))
  if (!interactive) return false
  const descriptor = normalized(`${control?.text} ${control?.ariaLabel} ${control?.id} ${control?.name}`)
  return /connect|connexion|sign[ -]?in|log[ -]?in|continue|continuer|suivant|next|anmelden|einloggen|entrar|iniciar sesi[oó]n|accedi|ログイン/.test(descriptor)
}

const CURRENT_PASSWORD_HINT = /old|current|actuel|ancien|existing|previous|pr[ée]c[ée]dent/
const NEW_PASSWORD_HINT = /new|nouveau|nouvel|confirm|repeat|retype|verif|again|encore/

function passwordRole(field) {
  const autocomplete = normalized(field.autocomplete)
  if (autocomplete === 'current-password') return 'current'
  if (autocomplete === 'new-password') return 'new'
  const descriptor = normalized(`${field.name} ${field.id} ${field.placeholder}`)
  if (CURRENT_PASSWORD_HINT.test(descriptor)) return 'current'
  if (NEW_PASSWORD_HINT.test(descriptor)) return 'new'
  return ''
}

// Reconnaît un formulaire de changement (ou de création) de mot de passe :
// plusieurs champs mot de passe, ou un champ `new-password`. Renvoie l’ancien
// mot de passe (s’il est demandé) et le nouveau, confirmé de façon cohérente.
export function detectPasswordChange(fields) {
  const passwords = fields.filter((field) => field.visible
    && normalized(field.type) === 'password'
    && String(field.value || ''))
  const roles = passwords.map(passwordRole)
  if (!roles.includes('new') && passwords.length < 2) return null

  let current = passwords.filter((_, index) => roles[index] === 'current')
  let fresh = passwords.filter((_, index) => roles[index] === 'new')
  const unknown = passwords.filter((_, index) => !roles[index])

  if (!current.length && !fresh.length) {
    // Aucun indice : « nouveau + confirmation » s’ils sont identiques,
    // sinon « ancien puis nouveau(x) ».
    if (passwords.length === 2 && passwords[0].value === passwords[1].value) fresh = passwords
    else [current, fresh] = [passwords.slice(0, 1), passwords.slice(1)]
  } else if (!current.length && fresh.length && unknown.length) {
    current = unknown.slice(0, 1)
    fresh = [...fresh, ...unknown.slice(1)]
  } else {
    fresh = [...fresh, ...unknown]
  }

  const newValues = new Set(fresh.map((field) => String(field.value)))
  if (newValues.size !== 1) return null
  const newPassword = [...newValues][0]
  const currentPassword = String(current[0]?.value || '')
  if (currentPassword === newPassword) return null
  return { currentPassword, newPassword }
}

// Identifiant déclaré explicitement par le site (y compris le champ caché
// `autocomplete="username"` recommandé sur les pages de changement de mot de passe).
export function detectExplicitUsername(fields) {
  return fields.findIndex((field) => ['username', 'email'].includes(normalized(field.autocomplete))
    && ['text', 'email', 'tel', 'hidden', ''].includes(normalized(field.type))
    && String(field.value || '').trim())
}

export function isPasswordChangeAction(control) {
  const descriptor = normalized(`${control?.text} ${control?.ariaLabel} ${control?.id} ${control?.name} ${control?.value}`)
  return /enregistr|sauvegard|save|update|mettre [àa] jour|modifier|changer|change|valider|confirm|submit|envoyer|appliquer|apply|reset|r[ée]initialiser|d[ée]finir/.test(descriptor)
}

export function buildCredentialCandidate(url, username, password, createdAt = Date.now(), previousPassword = '') {
  let parsed
  try {
    parsed = new URL(url)
  } catch (_) {
    return null
  }

  const cleanUsername = String(username || '').trim()
  const cleanPassword = String(password || '')
  const cleanPrevious = String(previousPassword || '')
  // Sans identifiant, seul un changement de mot de passe (ancien mot de passe
  // connu) permet de retrouver le compte dans Clave.
  if (parsed.protocol !== 'https:' || !cleanPassword || (!cleanUsername && !cleanPrevious)) return null

  const candidate = {
    origin: parsed.origin,
    username: cleanUsername,
    password: cleanPassword,
    createdAt,
  }
  if (cleanPrevious && cleanPrevious !== cleanPassword) candidate.previousPassword = cleanPrevious
  else if (!cleanUsername) return null
  return candidate
}

export function isCandidateFresh(candidate, now = Date.now(), ttl = 120_000) {
  const createdAt = Number(candidate?.createdAt)
  return Number.isFinite(createdAt) && createdAt <= now && now - createdAt < ttl
}

export function buildPendingCandidateModel(candidate) {
  const model = {
    origin: candidate.origin,
    username: candidate.username,
    action: candidate.action,
  }
  // Libellé de l’entrée existante, pour montrer quel compte sera mis à jour.
  if (typeof candidate.label === 'string' && candidate.label.trim()) model.label = candidate.label.trim()
  return model
}

export function watchLoginCompletion({ hasVisibleLogin, onComplete, subscribe }) {
  let active = true
  let unsubscribe = () => {}
  const check = () => {
    if (!active || hasVisibleLogin()) return
    active = false
    unsubscribe()
    onComplete()
  }
  unsubscribe = subscribe(check) || (() => {})
  check()
  return () => {
    if (!active) return
    active = false
    unsubscribe()
  }
}
