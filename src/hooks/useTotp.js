import { createContext, useContext, useEffect, useRef, useState } from 'react'
import { useInView } from 'motion/react'
import { readField, readTotpPreviews } from '../lib/vaultSecrets.js'

// La liste et la fiche partagent une lecture uniquement tant que l’accès est à l’écran.
export const TotpContext = createContext(null)

// Un seul réveil par seconde pour la liste et la fiche. Les codes qui expirent
// ensemble sont renouvelés à partir d’une seule lecture du coffre.
export function createTotpDisplays() {
  const displays = new Map()
  let timer
  let queued = false

  function publish(item, value) {
    item.value = value
    for (const notify of item.listeners) notify(value)
  }

  function schedule() {
    if (queued) return
    queued = true
    queueMicrotask(tick)
  }

  function tick() {
    queued = false
    clearTimeout(timer)
    if (document.hidden) return
    const now = Date.now()
    const due = []
    let ticking = false
    for (const item of displays.values()) {
      if (item.value?.waiting || item.value?.reveal) continue
      const left = item.expiresAt - now
      if (left <= 0 || left > 30_000) {
        due.push(item)
        continue
      }
      ticking = true
      const remaining = Math.ceil(left / 1000)
      if (item.value.remaining !== remaining) publish(item, { code: item.value.code, remaining })
    }
    if (ticking) timer = setTimeout(tick, 1000 - now % 1000)
    for (let i = 0; i < due.length; i += 64) refresh(due.slice(i, i + 64))
  }

  async function refresh(items, explicit = false, retry = true) {
    if (document.hidden) return
    const start = Date.now()
    for (const item of items) publish(item, { waiting: true })
    let results
    try {
      results = explicit
        ? [await readField('generer_totp', items[0].target, true)]
        : await readTotpPreviews(items.map(item => item.target))
    } catch {
      results = []
    }
    if (document.hidden) return
    const now = Date.now()
    const expired = []
    items.forEach((item, index) => {
      // Une ligne sortie de l’écran puis revenue a sa propre lecture.
      if (!item.listeners.size) return
      const result = results?.[index]
      const expiresAt = (result?.expires_at ?? Math.floor(now / 1000) + Number(result?.remaining)) * 1000
      if (retry && expiresAt >= start && expiresAt <= now) {
        expired.push(item)
      } else if (expiresAt > now && expiresAt <= now + 30_000 && typeof result?.code === 'string' && /^\d{6}$/.test(result.code)) {
        item.expiresAt = expiresAt
        publish(item, { code: result.code, remaining: Math.ceil((expiresAt - now) / 1000) })
      } else {
        publish(item, { failed: explicit, reveal: () => refresh([item], true) })
      }
    })
    if (expired.length) refresh(expired, false, false)
    schedule()
  }

  return function subscribe(target, notify) {
    const { reference } = target
    let item = displays.get(reference)
    if (!item) {
      item = { target, listeners: new Set(), expiresAt: 0 }
      displays.set(reference, item)
      schedule()
    }
    item.listeners.add(notify)
    if (item.value) notify(item.value)
    return () => {
      item.listeners.delete(notify)
      if (!item.listeners.size) displays.delete(reference)
      if (!displays.size) clearTimeout(timer)
    }
  }
}

export function useTotp({ reference, category, index }) {
  const subscribe = useContext(TotpContext)
  const container = useRef(null)
  const visible = useInView(container)
  const [state, setState] = useState({})

  useEffect(() => {
    if (!visible) return
    let stop
    function syncVisibility() {
      if (document.hidden) {
        stop?.()
        stop = null
        setState({})
      } else {
        stop ??= subscribe({ reference, category, index }, setState)
      }
    }
    syncVisibility()
    document.addEventListener('visibilitychange', syncVisibility)
    return () => {
      document.removeEventListener('visibilitychange', syncVisibility)
      stop?.()
      setState({})
    }
  }, [subscribe, reference, category, index, visible])

  return { container, ...state }
}
