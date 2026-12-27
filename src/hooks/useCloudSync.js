import { useCallback, useEffect, useRef, useState } from 'react'
import { tauri, errorMessage } from '../lib/tauri.js'

function canResume(report) {
  return report.actif && !['acces', 'session', 'preuve', 'ancienne', 'corrompu', 'incompatible'].includes(report.etat)
}

export function useCloudSync(phase) {
  const [report, setReport] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [realtime, setRealtime] = useState('deconnecte')
  const [automatic, setAutomatic] = useState(false)
  const session = useRef(0)
  const active = useRef(false)
  const queued = useRef(false)
  const enabled = useRef(false)
  const timer = useRef()
  const retries = useRef(0)
  const opened = useRef(false)

  const run = useCallback(async function submit(operation) {
    if (!opened.current) return
    if (active.current) {
      if (operation === 'reprendre') queued.current = true
      return
    }
    const current = session.current
    clearTimeout(timer.current)
    active.current = true
    setBusy(true)
    setError('')
    let retry = false
    try {
      const result = await tauri.invoke('gerer_ordinateurs_cloud', { operation })
      if (session.current !== current) return
      if (!result?.coffre) throw 'Connectez-vous à Clave Cloud depuis l’écran de verrouillage.'
      const next = result.coffre
      setReport(next)
      enabled.current = canResume(next)
      if (!enabled.current) queued.current = false
      if (next.etat === 'termine') setRealtime(previous => previous === 'distant' ? 'abonne' : previous)
      retry = next.actif && ['hors_ligne', 'incertain', 'expire', 'attente'].includes(next.etat)
    } catch (cause) {
      if (session.current !== current) return
      setError(errorMessage(cause, 'Impossible de vérifier le compte Cloud.'))
      retry = operation === 'reprendre'
    } finally {
      if (session.current === current) {
        active.current = false
        setBusy(false)
        if (queued.current) {
          queued.current = false
          timer.current = setTimeout(() => submit('reprendre'), 800)
        } else if (retry && retries.current < 3) {
          const delay = 2000 * 4 ** retries.current++ + Math.random() * 800
          timer.current = setTimeout(() => submit('reprendre'), delay)
        } else retries.current = 0
      }
    }
  }, [])

  useEffect(() => {
    let alive = true
    const stops = []
    const listen = (name, handler) => tauri.listen(name, handler).then(stop => {
      if (alive) stops.push(stop)
      else stop()
    }).catch(() => {})
    const schedule = () => {
      if (!enabled.current || !opened.current) return
      clearTimeout(timer.current)
      setReport(previous => previous?.actif ? { ...previous, etat: 'attente' } : previous)
      timer.current = setTimeout(() => run('reprendre'), 800)
    }
    listen('realtime-cloud', ({ payload }) => {
      if (opened.current) setRealtime(payload)
    })
    listen('auto-cloud', ({ payload }) => {
      if (!opened.current) return
      setAutomatic(payload === true)
      if (!payload) setRealtime(previous => previous === 'distant' ? 'abonne' : previous)
    })
    listen('rapport-cloud', ({ payload }) => {
      if (!opened.current || !payload?.actif) return
      enabled.current = canResume(payload)
      if (!enabled.current) {
        clearTimeout(timer.current)
        queued.current = false
      }
      setError('')
      setReport(payload)
    })
    listen('etat-cloud', ({ payload }) => {
      if (opened.current) setReport(previous => ({ ...previous, etat: payload }))
    })
    window.addEventListener('online', schedule)
    return () => {
      alive = false
      stops.forEach(stop => stop())
      clearTimeout(timer.current)
      window.removeEventListener('online', schedule)
    }
  }, [run])

  useEffect(() => {
    opened.current = phase === 'unlocked'
    if (!opened.current) {
      session.current++
      enabled.current = false
      setRealtime('deconnecte')
      setAutomatic(false)
      active.current = false
      queued.current = false
      clearTimeout(timer.current)
      setReport(null)
      setBusy(false)
      setError('')
    }
  }, [phase, run])
  return { report, busy, error, run, realtime, automatic }
}
