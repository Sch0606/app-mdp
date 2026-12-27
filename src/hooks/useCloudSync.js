import { useCallback, useEffect, useRef, useState } from 'react'
import { tauri, errorMessage } from '../lib/tauri.js'

function canResume(report) {
  return report.actif && !['acces', 'session', 'preuve', 'ancienne', 'corrompu', 'incompatible'].includes(report.etat)
}

export function useCloudSync(phase, blocked) {
  const [intent, connect] = useState(false)
  const [link, setLink] = useState(null)
  const started = useRef(0)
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
    const association = operation?.association
    const onboarding = operation === 'connecter' || association !== undefined
    if (operation === 'connecter' || association === 'offrir' || (association === 'chercher' && !started.current)) {
      started.current = Date.now()
      setLink({ phase: 'connexion' })
    }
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
      if (onboarding) {
        if (association === 'annuler') setLink(null)
        else if (next.liaison) setLink(next.liaison)
        else if (next.etat === 'attente') setLink({ phase: 'interrompu' })
        else setLink({ phase: next.etat })
      }
      setReport(next)
      enabled.current = canResume(next)
      if (!enabled.current) queued.current = false
      if (next.etat === 'termine') setRealtime(previous => previous === 'distant' ? 'abonne' : previous)
      retry = !association && next.actif && ['hors_ligne', 'incertain', 'expire', 'attente'].includes(next.etat)
    } catch (cause) {
      if (session.current !== current) return
      setError(errorMessage(cause, 'Impossible de vérifier le compte Cloud.'))
      if (onboarding) setLink(association === 'annuler' ? null : { phase: 'erreur' })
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
    if (phase !== 'unlocked' || !report?.actif || !report.admin || (link && link.phase !== 'termine') || busy) return
    let alive = true
    const stop = tauri.listen('demande-association', () => {
      if (alive && opened.current && enabled.current) run({ association: 'offrir' })
    })
    return () => {
      alive = false
      stop.then(unlisten => unlisten()).catch(() => {})
    }
  }, [phase, report?.actif, report?.admin, link, busy, run])

  useEffect(() => {
    if (busy || phase !== 'unlocked' || !link || !started.current) return
    const search = link.phase === 'recherche'
    const poll = search || ['offre', 'demande', 'defi', 'attente'].includes(link.phase)
    if (!poll && !link.code) return
    const remaining = started.current + 300000 - Date.now()
    const timeout = setTimeout(() => {
      if (Date.now() >= started.current + 300000) setLink({ phase: 'expire' })
      else if (poll) run({ association: search ? 'chercher' : 'suivre' })
    }, poll ? Math.min(remaining, search ? 3500 : 1800) : remaining)
    return () => clearTimeout(timeout)
  }, [busy, link, phase, run])

  function closeLink() {
    if (busy) return
    if (['offre', 'demande', 'defi', 'confirmer', 'comparer', 'attente'].includes(link?.phase)) {
      run({ association: 'annuler' })
    }
    started.current = 0
    setLink(null)
  }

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
    if (opened.current && phase !== 'unlocked') connect(false)
    opened.current = phase === 'unlocked'
    if (!opened.current) {
      session.current++
      started.current = 0
      setLink(null)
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
  // L’ouverture de session doit précéder la consommation de la demande.
  useEffect(() => {
    if (phase !== 'unlocked' || blocked || busy || !intent || !opened.current) return
    connect(false)
    run('connecter')
  }, [intent, phase, blocked, busy, run])
  return { report, busy, error, run, realtime, automatic, intent, connect, link, closeLink }
}
