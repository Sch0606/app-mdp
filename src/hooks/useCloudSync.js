import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { canResume, cloudSyncStatus } from '../lib/cloudSyncStatus.js'
import { tauri, errorMessage } from '../lib/tauri.js'

export function useCloudSync(phase, blocked, accountRevision) {
  const checked = useRef(false)
  const [link, setLink] = useState(null)
  const started = useRef(0)
  const [report, setReport] = useState(null)
  const [busy, setBusy] = useState(false)
  const [automatic, setAutomatic] = useState(false)
  const [channel, setChannel] = useState(null)
  const [offline, setOffline] = useState(() => !navigator.onLine)
  const [refreshError, setRefreshError] = useState('')
  const [error, setError] = useState('')
  const [codeError, setCodeError] = useState('')
  const session = useRef(0)
  const active = useRef(false)
  const queued = useRef(false)
  const resume = useRef(null)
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
    const checking = operation === 'statut'
    const association = operation?.association
    const validating = Boolean(operation?.valider_association)
    const connecting = operation === 'connecter' || operation === 'connecter_avec_trousseau'
    const onboarding = connecting || association !== undefined || validating
    if (connecting) {
      started.current = Date.now()
      setLink(null)
      setReport(previous => previous?.actif ? previous : { etat: 'connexion', disponible: true })
    }
    clearTimeout(timer.current)
    active.current = true
    setBusy(true)
    setError('')
    if (onboarding) setCodeError('')
    let retry = false
    let connect = false
    let waiting = false
    function accountStatus(status) {
      waiting = status === 'en_attente'
      queued.current = false
      resume.current = waiting ? 'statut' : null
      setLink(null)
      setReport({ compte: status || 'indisponible' })
    }
    try {
      if (checking) {
        const status = await tauri.invoke('statut_cloud', { synchronisation: true })
        if (session.current !== current) return
        if (status === 'pret') connect = true
        else if (status === 'actif') {
          // Un rapport natif a pu arriver pendant la consultation du statut.
          if (resume.current === 'statut') resume.current = null
          setReport(previous => previous?.actif ? previous : { etat: 'initialisation', actif: true, disponible: true })
        } else if (status === 'suspendu') {
          resume.current = null
          setReport({ etat: 'suspendu', suspendu: true, actif: false, disponible: true })
        } else if (status) accountStatus(status)
        return
      }
      let result = await tauri.invoke('gerer_ordinateurs_cloud', { operation })
      if (session.current !== current) return
      if (result === 'code_envoye') {
        started.current = Date.now()
        setCodeError('')
        setLink({ phase: 'validation', demande: 'email', appareils: [] })
        return
      }
      const challenge = result?.coffre?.liaison
      if (challenge?.phase === 'validation' && challenge.appareils?.length === 0) {
        result = await tauri.invoke('gerer_ordinateurs_cloud', {
          operation: { valider_association: { demande: challenge.demande, facteur: 'email', code: '' } },
        })
        if (session.current !== current) return
      }
      // Une reprise ou une déconnexion peut intervenir entre le statut et
      // l’opération. Ne jamais rejouer un code ou une autorisation.
      if (!result?.coffre) {
        accountStatus(typeof result === 'string' ? result : 'indisponible')
        return
      }
      const next = result.coffre
      if (operation === 'sauvegardes' || operation?.restaurer_point) {
        if (next.etat === 'restaure_local') {
          setReport(next)
          queued.current = true
        } else if (next.etat === 'restaure') {
          setReport({ ...next, etat: 'termine' })
        }
        return next
      }
      // Une panne avant la création de la liaison exige de reprendre la
      // première connexion. « reprendre » ne traite que les coffres déjà liés.
      const reconnect = (connecting || validating || Boolean(association?.ouvrir)) && !next.actif && next.etat === 'hors_ligne'
      if (onboarding) {
        const silent = ['termine', 'accepte', 'association_indisponible', 'ouverture_requise', 'suspendu', 'hors_ligne', 'attente', 'annule', 'conflit']
        if (next.etat === 'mot_de_passe_incorrect') {
          setCodeError('Impossible d’ouvrir le coffre synchronisé. Vérifiez le mot de passe maître du premier ordinateur.')
          return
        }
        if (association === 'annuler') setLink(null)
        else if (next.liaison) setLink(next.liaison)
        else if (silent.includes(next.etat)) setLink(null)
        else setLink({ phase: next.etat })
      }
      setReport(next)
      resume.current = reconnect ? 'connecter' : canResume(next) ? 'reprendre' : null
      if (!resume.current) queued.current = false
      retry = reconnect || (!association && next.actif && ['hors_ligne', 'incertain', 'expire', 'attente', 'association_indisponible'].includes(next.etat))
    } catch (cause) {
      if (session.current !== current) return
      if (validating) {
        setCodeError(errorMessage(cause, 'Impossible de vérifier le code.'))
        return
      }
      setError(errorMessage(cause, 'Impossible de vérifier le compte Cloud.'))
      if (checking || connecting) {
        accountStatus('indisponible')
        resume.current = 'statut'
        retry = true
        return
      }
      if (onboarding) setLink(association === 'annuler' ? null : { phase: 'erreur' })
      retry = operation === 'reprendre'
    } finally {
      if (session.current === current) {
        active.current = false
        setBusy(false)
        if (connect) {
          submit('connecter')
        } else if (waiting) {
          timer.current = setTimeout(() => submit('statut'), 15000)
        } else if (queued.current) {
          queued.current = false
          timer.current = setTimeout(() => submit('reprendre'), 0)
        } else if (retry && resume.current && retries.current < 3) {
          const delay = 2000 * 4 ** retries.current++ + Math.random() * 800
          timer.current = setTimeout(() => submit(resume.current), delay)
        } else retries.current = 0
      }
    }
  }, [])

  useEffect(() => {
    if (busy || phase !== 'unlocked' || !started.current || !['validation', 'mot_de_passe'].includes(link?.phase)) return
    const timeout = setTimeout(() => {
      setLink(null)
      setReport(previous => ({ ...previous, etat: 'expire' }))
    }, Math.max(0, started.current + 300000 - Date.now()))
    return () => clearTimeout(timeout)
  }, [busy, link, phase])

  function closeLink() {
    if (busy) return
    if (link?.demande !== 'email' && ['validation', 'mot_de_passe'].includes(link?.phase)) run({ association: 'annuler' })
    started.current = 0
    setCodeError('')
    setLink(null)
  }

  useEffect(() => {
    let alive = true
    const disconnected = () => setOffline(true)
    const connected = () => {
      setOffline(false)
      if (!resume.current || !opened.current) return
      clearTimeout(timer.current)
      timer.current = setTimeout(() => run(resume.current), 0)
    }
    // Rust pilote le canal et les transferts. Les événements ne déclenchent
    // aucune nouvelle requête depuis la vue.
    const listen = (name, update) => tauri.listen(name, ({ payload }) => {
      if (alive && opened.current) update(payload)
    })
    const reportListener = listen('rapport-cloud', payload => {
      if (!payload?.actif) return
      resume.current = canResume(payload) ? 'reprendre' : null
      if (!resume.current || payload.etat === 'termine') {
        clearTimeout(timer.current)
        queued.current = false
      }
      setError('')
      setReport(payload)
    })
    const listeners = [
      reportListener,
      listen('auto-cloud', setAutomatic),
      listen('realtime-cloud', status => {
        if (status !== 'distant') setChannel(status)
      }),
    ]
    window.addEventListener('online', connected)
    window.addEventListener('offline', disconnected)
    return () => {
      alive = false
      for (const stop of listeners) stop.then(unlisten => unlisten()).catch(() => {})
      clearTimeout(timer.current)
      window.removeEventListener('online', connected)
      window.removeEventListener('offline', disconnected)
    }
  }, [run])

  useEffect(() => {
    opened.current = phase === 'unlocked'
    // Changer de compte dans le navigateur invalide aussi les travaux du
    // compte précédent, même si le coffre est resté ouvert.
    if (!opened.current || accountRevision > 0) {
      checked.current = false
      session.current++
      started.current = 0
      setLink(null)
      resume.current = null
      retries.current = 0
      setCodeError('')
      active.current = false
      queued.current = false
      clearTimeout(timer.current)
      setReport(null)
      setBusy(false)
      setAutomatic(false)
      setChannel(null)
      setRefreshError('')
      setError('')
    }
  }, [phase, accountRevision])

  // Rust reprend les liaisons actives à l’ouverture. Ici, amorcer seulement
  // celles qui manquent, une fois le kit local sauvegardé.
  useEffect(() => {
    if (phase !== 'unlocked' || blocked || checked.current) return
    checked.current = true
    run('statut')
  }, [phase, blocked, run, accountRevision])

  // Le premier rapport peut précéder le montage de la vue.
  useEffect(() => {
    if (phase !== 'unlocked' || blocked || report?.etat !== 'initialisation' || busy || automatic || error) return
    const timeout = setTimeout(() => run('reprendre'), 15000)
    return () => clearTimeout(timeout)
  }, [phase, blocked, report?.etat, busy, automatic, error, run])

  const indicator = useMemo(() => cloudSyncStatus({
    report, busy: busy || automatic, channel, offline, error: refreshError || error, link,
  }), [report, busy, automatic, channel, offline, refreshError, error, link])
  return { report, busy, error: refreshError || error, run, link, closeLink, codeError, indicator, setRefreshError }
}
