import { useEffect, useMemo, useState } from 'react'
import { duplicatePairKey } from '../lib/healthDomains.js'

const DISMISSED_DUPLICATES_KEY = 'clave-dismissed-duplicates'
const empty = { status: 'done', pairs: [] }
const pending = { status: 'loading', pairs: [] }

// Seules des empreintes SHA-256 sont stockées : aucun domaine ni identifiant en clair.
async function hashPairKey(key) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function readDismissedDuplicates() {
  try {
    const value = JSON.parse(localStorage.getItem(DISMISSED_DUPLICATES_KEY) || '[]')
    return new Set(Array.isArray(value) ? value : [])
  } catch {
    return new Set()
  }
}

export function useDuplicatePairs(entries, pairs) {
  const [result, setResult] = useState(null)
  const [dismissed, setDismissed] = useState(readDismissedDuplicates)

  useEffect(() => {
    if (!pairs?.length) {
      setResult(null)
      return
    }
    let active = true
    const lookup = new Map(entries.map(entry => [entry.reference, entry]))
    Promise.all(pairs.map(async pair => {
      const keep = lookup.get(pair.keep)
      const drop = lookup.get(pair.drop)
      if (!keep || !drop) throw new Error('Accès indisponible.')
      const key = await hashPairKey(duplicatePairKey(keep, drop))
      return { ...pair, keep, drop, key }
    })).then(resolved => {
      if (active) setResult({ entries, source: pairs, status: 'done', pairs: resolved })
    }).catch(() => {
      if (active) setResult({ entries, source: pairs, status: 'error', pairs: [] })
    })
    return () => { active = false }
  }, [entries, pairs])

  function dismiss(key) {
    const next = new Set(dismissed).add(key)
    setDismissed(next)
    try { localStorage.setItem(DISMISSED_DUPLICATES_KEY, JSON.stringify([...next])) } catch { /* stockage indisponible */ }
  }

  const matches = result?.entries === entries && result.source === pairs
  const current = !pairs?.length ? empty : matches ? result : pending
  const visible = useMemo(() => current.pairs.filter(pair => !dismissed.has(pair.key)), [current.pairs, dismissed])
  return { status: current.status, pairs: visible, dismiss }
}
