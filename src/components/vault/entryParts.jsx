import { readField } from '../../lib/vaultSecrets.js'
import { ShieldCheck } from '../ui/icons.js'
import { useEffect, useState } from 'react'
import { embeddedIcon } from '../../lib/security.js'
import { resolveSiteIcon } from '../../lib/siteIcon.js'

// Éléments partagés entre la liste des accès et la fiche détaillée.

// Pas de cache global des domaines dans la WebView. Le cache Rust est lié à la session.

function initials(value = '') {
  return value.trim().slice(0, 2).toUpperCase() || '--'
}

export function formatTotp(code = '') {
  return code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code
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

export function TotpCode({ entry, onCopy }) {
  const [manual, setManual] = useState(0)
  const [waiting, setWaiting] = useState(false)
  const [totp, setTotp] = useState(null)
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000))

  useEffect(() => {
    let active = true
    let refreshTimer
    let tickTimer

    async function refresh() {
      if (document.hidden) return
      try {
        const result = await readField('generer_totp', entry, manual > 0)
        if (!active || document.hidden) return
        const current = Math.floor(Date.now() / 1000)
        const expiresAt = result.expires_at ?? current + Number(result.remaining)
        const delay = expiresAt * 1000 - Date.now()
        if (!(delay > 0 && delay <= 30_000)) return
        setNow(current)
        setTotp({ code: result.code, expiresAt })
        refreshTimer = setTimeout(() => {
          setTotp(null)
          if (!manual && active) refresh()
        }, delay)
      } catch (_) {
        if (active) setTotp(null)
      } finally {
        if (active) setWaiting(false)
      }
    }

    function conceal() {
      if (!document.hidden) return
      active = false
      clearTimeout(refreshTimer)
      setTotp(null)
      setWaiting(false)
    }
    document.addEventListener('visibilitychange', conceal)
    setTotp(null)
    refresh()
    tickTimer = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000)
    return () => {
      active = false
      clearTimeout(refreshTimer)
      clearInterval(tickTimer)
      document.removeEventListener('visibilitychange', conceal)
    }
  }, [entry.reference, entry.category, entry.index, manual])

  const remaining = Math.max(0, (totp?.expiresAt || now) - now)
  if (!totp) {
    return (
      <span className="entry-totp-code totp-actions">
        <button type="button" disabled={waiting} onClick={() => { setWaiting(true); setManual(value => value + 1) }} aria-label={`Afficher le code temporaire de ${entry.plateforme}`}>{waiting ? '…' : 'Voir 2FA'}</button>
        <button type="button" onClick={() => onCopy(entry)} aria-label={`Copier le code temporaire de ${entry.plateforme}`}>Copier</button>
      </span>
    )
  }
  return (
    <button className="entry-totp-code" type="button" onClick={() => onCopy(entry)} aria-label={`Copier le code temporaire de ${entry.plateforme}`} title="Copier le code temporaire">
      <ShieldCheck className="entry-totp-shield" size={17} strokeWidth={2.2} />
      <span className="entry-totp-pill">{(remaining > 0 && formatTotp(totp?.code)) || '2FA'}</span>
      <small>{remaining} s</small>
    </button>
  )
}
