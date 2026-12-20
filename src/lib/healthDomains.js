/**
 * Hôte normalisé d’un site, aligné sur `normalized_host` (autofill.rs) :
 * schéma https:// implicite, minuscules, sans point final ni `www.`.
 */
export function normalizeDomain(value = '') {
  const trimmed = String(value || '').trim()
  if (!trimmed) return ''
  try {
    const url = new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return ''
    const host = url.hostname.replace(/\.$/, '').toLowerCase()
    return host.startsWith('www.') ? host.slice(4) : host
  } catch {
    return ''
  }
}

/**
 * Vrai si le site appartient à un service de l’annuaire 2FA (`domains`, un Set
 * de domaines normalisés) : l’hôte lui-même ou l’un de ses domaines parents.
 */
export function supportsTwoFactor(site, domains) {
  const host = normalizeDomain(site)
  if (!host || !domains?.size) return false
  const labels = host.split('.')
  for (let start = 0; start < labels.length - 1; start += 1) {
    if (domains.has(labels.slice(start).join('.'))) return true
  }
  return false
}

function duplicateIdentity(entry) {
  const domain = normalizeDomain(entry.site)
  const username = String(entry.email || '').trim().toLowerCase()
  return domain && username ? `${domain}\n${username}` : ''
}

/** Clé stable d’une paire : indépendante de l’ordre et des index (qui bougent). */
export function duplicatePairKey(first, second) {
  const identity = duplicateIdentity(first)
  const marks = [first, second]
    .map((entry) => `${entry.category}\u0000${Number(entry.created_at || 0)}\u0000${entry.plateforme || ''}`)
    .sort()
  return [identity, ...marks].join('\u0001')
}

/**
 * Paires d’entrées au même domaine normalisé et au même identifiant,
 * toutes catégories confondues. `dismissed` contient les clés de paires
 * marquées « pas des doublons ».
 */
export function findDuplicateEntries(entries, dismissed = new Set()) {
  const groups = new Map()
  entries.forEach((entry) => {
    const identity = duplicateIdentity(entry)
    if (!identity) return
    if (!groups.has(identity)) groups.set(identity, [])
    groups.get(identity).push(entry)
  })

  const pairs = []
  groups.forEach((group, identity) => {
    for (let i = 0; i < group.length; i += 1) {
      for (let j = i + 1; j < group.length; j += 1) {
        const key = duplicatePairKey(group[i], group[j])
        if (dismissed.has(key)) continue
        // La plus récemment modifiée en premier : c’est elle que la fusion conserve.
        const [keep, drop] = Number(group[j].updated_at || 0) > Number(group[i].updated_at || 0)
          ? [group[j], group[i]]
          : [group[i], group[j]]
        pairs.push({ key, domain: identity.split('\n')[0], keep, drop })
      }
    }
  })
  return pairs
}
