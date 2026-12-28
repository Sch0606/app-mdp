import { useEffect, useEffectEvent, useState } from 'react'
import { tauri } from '../lib/tauri.js'
import { installedRelease, markReleaseSeen, rememberUpdate, updateErrorMessage } from '../lib/updates.js'

const CHECK_INTERVAL = 30 * 60 * 1000
// Réseau absent au réveil ou version en cours de publication : réessayer vite.
const RETRY_INTERVAL = 5 * 60 * 1000
const files = import.meta.glob('../../docs/releases/*.md', { eager: true, query: '?raw', import: 'default' })
const archive = Object.fromEntries(Object.entries(files).map(([path, notes]) => [
  path.split('/').pop().replace(/\.md$/, ''), notes,
]))

export function useAppUpdates(phase, configured) {
  const ready = phase !== 'loading'
  const unlocked = phase === 'unlocked'
  const [release, setRelease] = useState(null)
  const [available, setAvailable] = useState(null)
  const [deferred, setDeferred] = useState('')
  const [nextCheck, setNextCheck] = useState(0)
  const [operation, setOperation] = useState('')
  const [status, setStatus] = useState('Version installée.')
  const [installError, setInstallError] = useState('')
  const [restartRequired, setRestartRequired] = useState(false)

  useEffect(() => {
    if (!ready) return
    let active = true
    async function readVersion() {
      try {
        const version = await tauri.app.getVersion()
        if (active && version) {
          setRelease(installedRelease(version, configured, import.meta.env.VITE_CLAVE_RELEASE_NOTES, archive))
        }
      } catch { /* La recherche reste possible sans le numéro de version. */ }
    }
    readVersion()
    return () => { active = false }
  }, [ready, configured])

  // La prochaine mise à jour part de cette version, même si Clave est quitté
  // sans fermer la notification. Un démarrage verrouillé ne la consomme pas.
  useEffect(() => {
    if (unlocked && release?.unread) markReleaseSeen(release.version)
  }, [unlocked, release])

  useEffect(() => () => {
    available?.close?.().catch(() => {})
  }, [available])

  async function check(automatic = false) {
    if (operation || restartRequired) return
    setOperation('check')
    let delay = CHECK_INTERVAL
    if (!automatic) setStatus('Recherche en cours…')
    try {
      const update = await tauri.updater.check({ timeout: 15_000 })
      setAvailable(update)
      setInstallError('')
      if (update) setStatus(`Version ${update.version} disponible.`)
      else setStatus(automatic ? 'Version installée.' : 'Clave est à jour.')
    } catch (cause) {
      delay = RETRY_INTERVAL
      if (!automatic) setStatus(updateErrorMessage(cause))
    } finally {
      setNextCheck(Date.now() + delay)
      setOperation('')
    }
  }

  // Un verrouillage suspend les recherches sans remettre le délai à zéro.
  const checkAutomatically = useEffectEvent(() => check(true))
  useEffect(() => {
    if (!unlocked || operation || restartRequired) return
    const timer = setTimeout(checkAutomatically, Math.max(0, nextCheck - Date.now()))
    return () => clearTimeout(timer)
  }, [unlocked, nextCheck, operation, restartRequired])

  async function install() {
    if (!available || operation) return
    setOperation('install')
    setInstallError('')
    let installed = restartRequired
    try {
      if (!installed) {
        setStatus('Installation de la mise à jour…')
        rememberUpdate(available)
        await available.downloadAndInstall()
        installed = true
        setRestartRequired(true)
      }
      setStatus('Redémarrage de Clave…')
      await tauri.process.relaunch()
    } catch {
      if (!installed) rememberUpdate(null)
      const message = installed
        ? 'Mise à jour installée. Fermez puis rouvrez Clave pour terminer.'
        : 'Installation impossible. Vérifiez votre connexion puis réessayez.'
      setInstallError(message)
      setStatus(message)
    } finally {
      setOperation('')
    }
  }

  function dismiss() {
    if (release?.unread) {
      setRelease({ ...release, unread: false, missed: [] })
    } else {
      setDeferred(available.version)
    }
  }

  return {
    release, available, status, installError, restartRequired,
    busy: Boolean(operation), installing: operation === 'install',
    showNotice: release?.unread || (available && available.version !== deferred),
    check: () => check(false), install, dismiss,
  }
}
