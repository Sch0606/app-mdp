import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { readField } from '../lib/vaultSecrets.js'

// L’horloge murale couvre la veille et l’horloge monotone résiste à un recul de l’heure.
function remaining(start) {
  return 30_000 - Math.max(Date.now() - start.wall, performance.now() - start.monotonic)
}

export function useSecretField(command, entry) {
  const [field, setField] = useState(null)
  const [error, setError] = useState('')
  const version = useRef(0)
  const [pending, setPending] = useState(false)
  const value = field && field.reference === entry?.reference && remaining(field.start) > 0
    ? field.value : null

  useLayoutEffect(() => {
    hide()
    const visibility = () => { if (document.hidden) hide() }
    window.addEventListener('blur', hide)
    window.addEventListener('pagehide', hide)
    document.addEventListener('visibilitychange', visibility)
    return () => {
      version.current += 1
      window.removeEventListener('blur', hide)
      window.removeEventListener('pagehide', hide)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [command, entry?.reference])
  useEffect(() => {
    if (!field) return undefined
    const timer = setTimeout(() => {
      if (field.request === version.current) hide()
    }, Math.max(0, remaining(field.start)))
    return () => clearTimeout(timer)
  }, [field])

  function hide() {
    setPending(false)
    version.current += 1
    setField(null)
    setError('')
  }

  async function toggle() {
    if (value !== null || pending) return hide()
    if (document.hidden) return
    const start = { wall: Date.now(), monotonic: performance.now() }
    setPending(true)
    const request = ++version.current
    setError('')
    try {
      const result = await readField(command, entry)
      if (request !== version.current || document.hidden || remaining(start) <= 0) return
      setField({ request, reference: entry.reference, value: result, start })
    } catch (cause) {
      if (request === version.current) setError(typeof cause === 'string' ? cause : 'Accès indisponible. Sélectionnez-le de nouveau.')
    } finally {
      if (request === version.current) setPending(false)
    }
  }

  return { value, hide, toggle, pending, error }
}
