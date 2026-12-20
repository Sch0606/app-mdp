import { useCallback, useEffect, useRef, useState } from 'react'
import { errorMessage, tauri } from '../lib/tauri.js'

const initial = { counts: new Map(), checked: 0, missing: 0, busy: true, error: '' }

export function useBreachCheck(entries) {
  const hasPasswords = entries.some(entry => entry.has_password)
  const [result, setResult] = useState(initial)
  const version = useRef(0)
  const breach = result.entries === entries ? result : initial

  const load = useCallback(async (mode) => {
    const request = ++version.current
    setResult(current => ({
      ...(mode === 'cache' ? initial : current), entries, busy: true, error: '',
    }))
    try {
      const report = await tauri.invoke('verifier_fuites', { mode })
      if (request !== version.current) return
      if (!Array.isArray(report?.compromised) || (report.checked && !Number.isFinite(report.checkedAt))) {
        throw new Error('Résultat de vérification indisponible.')
      }
      const current = new Set(entries.map(entry => entry.reference))
      if (report.compromised.some(item => !current.has(item.reference))) {
        throw new Error('Les accès ont changé. Rouvrez Santé pour actualiser les résultats.')
      }
      const counts = new Map(report.compromised.map(item => [item.reference, item.count]))
      setResult({ ...report, entries, counts, busy: false, error: '' })
    } catch (cause) {
      if (request !== version.current) return
      const error = errorMessage(cause, 'La vérification des fuites a échoué.')
      setResult(current => ({ ...current, busy: false, error }))
    }
  }, [entries])

  // La navigation, les modifications et l’expiration ne déclenchent aucun envoi à HIBP.
  useEffect(() => {
    if (!hasPasswords) {
      setResult(initial)
      return
    }
    load('cache')
    return () => { version.current += 1 }
  }, [load, hasPasswords])

  useEffect(() => {
    if (!breach.expiresAt || breach.busy) return
    const delay = Math.max(0, breach.expiresAt * 1000 - Date.now())
    const timer = setTimeout(() => load('cache'), delay)
    return () => clearTimeout(timer)
  }, [breach.expiresAt, breach.busy, load])

  const complete = breach.checked > 0 && breach.missing === 0
  return { ...breach, busy: hasPasswords && breach.busy, hasPasswords, complete, check: () => load(complete ? 'refresh' : 'check') }
}
