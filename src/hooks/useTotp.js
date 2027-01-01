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
    let delay = Infinity
    for (const item of displays.values()) {
      if (item.value?.waiting) continue
      const left = item.nextRead - now
      if (left <= 0 || left > 30_000) {
        due.push(item)
        continue
      }
      if (item.retryDelay) {
        delay = Math.min(delay, left)
        continue
      }
      delay = Math.min(delay, 1000 - now % 1000)
      const remaining = Math.ceil(left / 1000)
      if (item.value.remaining !== remaining) publish(item, { code: item.value.code, remaining })
    }
    if (delay < Infinity) timer = setTimeout(tick, delay)
    for (let i = 0; i < due.length; i += 64) refresh(due.slice(i, i + 64))
  }

  async function refresh(items, { single = false, retry = true } = {}) {
    if (document.hidden) return
    const start = Date.now()
    for (const item of items) publish(item, { waiting: true, failed: item.value?.failed })
    let results
    try {
      results = single
        ? [await readField('generer_totp', items[0].target)]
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
      if (!single && result === undefined) {
        // Si le lot n’a pas abouti, lire chaque code visible avec les mêmes contrôles.
        // Une réponse nulle pour un accès précis suit le délai de reprise normal.
        refresh([item], { single: true, retry })
      } else if (retry && expiresAt >= start && expiresAt <= now) {
        expired.push(item)
      } else if (expiresAt > now && expiresAt <= now + 30_000 && typeof result?.code === 'string' && /^\d{6}$/.test(result.code)) {
        item.nextRead = expiresAt
        item.retryDelay = 0
        publish(item, { code: result.code, remaining: Math.ceil((expiresAt - now) / 1000) })
      } else {
        // Reprendre sans clic, en espaçant les tentatives si l’accès reste indisponible.
        item.retryDelay = Math.min(30_000, item.retryDelay * 2 || 1000)
        item.nextRead = now + item.retryDelay
        publish(item, { failed: item.retryDelay > 1000 })
      }
    })
    if (expired.length) refresh(expired, { retry: false })
    schedule()
  }

  return function subscribe(target, notify) {
    const { reference } = target
    let item = displays.get(reference)
    if (!item) {
      item = { target, listeners: new Set(), nextRead: 0, retryDelay: 0 }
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
