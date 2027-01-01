import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { errorMessage, tauri } from '../lib/tauri.js'
import { useLocalProfile } from './useLocalProfile.js'

const connected = status => typeof status === 'string' && status.startsWith('connecte')
const local = new Set(['deconnecte', 'deconnecte_localement', 'deconnecte_nettoyage_en_attente', 'expire'])

export function useCloudAccount(phase, showToast) {
  const [status, setStatus] = useState(null)
  const [revision, setRevision] = useState(0)
  const [opening, setOpening] = useState(false)
  const profile = useLocalProfile(phase === 'unlocked', connected(status), local.has(status) || status === 'non_configure', revision)
  const sequence = useRef(0)
  const notify = useRef(showToast)
  notify.current = showToast

  // Ne jamais afficher le lien de connexion avant la réponse du trousseau.
  // Une ouverture du coffre ou une réponse du navigateur périme la lecture en cours.
  useEffect(() => {
    if (phase === 'loading') return
    let alive = true
    let timer
    async function read() {
      const current = ++sequence.current
      try {
        const value = await tauri.invoke('statut_cloud')
        if (!alive || current !== sequence.current) return
        setStatus(value || 'non_configure')
      } catch {
        if (alive && current === sequence.current) timer = setTimeout(read, 3000)
      }
    }
    const stop = tauri.listen('compte-cloud', ({ payload }) => {
      if (!alive || typeof payload !== 'string') return
      clearTimeout(timer)
      sequence.current++
      setStatus(payload)
      // L’activation d’un facteur peut rendre la synchronisation possible
      // sans changer le libellé de la session.
      setRevision(value => value + 1)
    })
    timer = setTimeout(read, 0)
    return () => {
      alive = false
      clearTimeout(timer)
      stop.then(unlisten => unlisten()).catch(() => {})
    }
  }, [phase])

  const open = useCallback(async ({ onError, inscription } = {}) => {
    if (opening) return
    setOpening(true)
    try {
      await tauri.invoke('ouvrir_portail_cloud', {
        sombre: document.documentElement.dataset.theme === 'dark',
        ...(import.meta.env.DEV && inscription && { inscription: true }),
      })
    } catch (reason) {
      const report = onError || notify.current
      report(errorMessage(reason, 'Impossible d’ouvrir le portail Clave.'))
    } finally {
      setOpening(false)
    }
  }, [opening])

  // Seule la fenêtre Tauri peut recevoir la demande. Les coffres fictifs
  // de Vite ne doivent jamais intercepter une inscription réelle.
  useEffect(() => {
    if (!import.meta.hot || !window.__TAURI_INTERNALS__) return
    const preview = () => open({ inscription: true })
    import.meta.hot.on('clave:connexion', preview)
    import.meta.hot.send('clave:connexion-ready')
    return () => import.meta.hot.off('clave:connexion', preview)
  }, [open])

  return useMemo(() => ({
    open, opening, revision, status, profile, connected: connected(status), canSignIn: local.has(status),
    manage: connected(status) || ['en_attente', 'reprise_bloquee', 'effacement_incomplet'].includes(status),
  }), [open, opening, revision, status, profile])
}
