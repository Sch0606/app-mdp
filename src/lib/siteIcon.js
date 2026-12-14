import { siEpicgames, siSteam } from 'simple-icons'
import { embeddedIcon, normalizeSiteUrl } from './security.js'
import { tauri } from './tauri.js'

// Certains sites bloquent les requêtes automatisées. Ces logos restent locaux.
const brands = new Map([
  ['epicgames.com', siEpicgames],
  ['steampowered.com', siSteam],
  ['steamcommunity.com', siSteam],
])

export async function resolveSiteIcon(site) {
  const normalized = normalizeSiteUrl(site)
  if (!normalized) return ''
  const url = new URL(normalized)
  const domain = url.hostname.split('.').slice(-2).join('.')
  // Alias d’affichage uniquement, sans étendre la correspondance aux sous-domaines.
  const brand = url.hostname === 'steam.com' || url.hostname === 'www.steam.com'
    ? siSteam : brands.get(domain)
  if (brand) return `data:image/svg+xml;base64,${btoa(brand.svg)}`

  // Seule l’origine est utile et le résolveur natif exige HTTPS.
  url.protocol = 'https:'
  const result = await tauri.invoke('resoudre_icone_site', { site: url.origin })
  return embeddedIcon(result?.iconUrl)
}
