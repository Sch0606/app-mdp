import { useEffect, useState } from 'react'
import { embeddedIcon } from '../../lib/security.js'
import { resolveSiteIcon } from '../../lib/siteIcon.js'

// Éléments partagés entre la liste des accès et la fiche détaillée.

// Pas de cache global des domaines dans la WebView. Le cache Rust est lié à la session.

function initials(value = '') {
  return value.trim().slice(0, 2).toUpperCase() || '--'
}

export function EntryAvatar({ entry, size = 'md' }) {
  const [failed, setFailed] = useState(false)
  const [resolvedIcon, setResolvedIcon] = useState('')

  useEffect(() => {
    setFailed(false)
    setResolvedIcon('')
    if (embeddedIcon(entry.icon_url) || !entry.site) return undefined
    let active = true
    resolveSiteIcon(entry.site)
      .then((icon) => {
        if (active) setResolvedIcon(icon)
      })
      .catch(() => {})
    return () => { active = false }
  }, [entry.icon_url, entry.plateforme, entry.site])

  const iconUrl = embeddedIcon(entry.icon_url) || resolvedIcon
  if (iconUrl && !failed) {
    return (
      <span className={`entry-avatar entry-avatar-with-image entry-avatar-${size}`}>
        <img className="entry-avatar-image" src={iconUrl} alt="" onError={() => setFailed(true)} />
      </span>
    )
  }
  return <span className={`entry-avatar entry-avatar-${size}`}>{initials(entry.plateforme)}</span>
}
