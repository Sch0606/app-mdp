import { targetOf, invalidateSecrets } from './lib/vaultSecrets.js'
import { useVaultHealth } from './hooks/useVaultHealth.js'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { Suspense, lazy, useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { LaunchScreen } from './components/auth/LaunchScreen.jsx'
import { LockScreen } from './components/auth/LockScreen.jsx'
import { Toast } from './components/overlays/Toast.jsx'
import { tauri, errorMessage } from './lib/tauri.js'
import { refreshVaultFromExternalChange } from './lib/externalVaultSync.js'
import { displayHotkey, hotkeyFromEvent, isModifierOnly, isReservedHotkey } from './lib/hotkeys.js'
import { motionProps } from './motion/presets.js'
import { initialVaultState, vaultReducer } from './state/vaultReducer.js'
import { msUntilNextSwitch, resolveDarkMode } from './lib/theme.js'
import { MAX_IMPORT_BYTES, allEntries, generateSecurePassword, normalizeSiteUrl, normalizeTags } from './lib/security.js'

const BackupDialog = lazy(() => import('./components/overlays/BackupDialog.jsx').then((module) => ({ default: module.BackupDialog })))
const CategoryContextMenu = lazy(() => import('./components/overlays/CategoryContextMenu.jsx').then((module) => ({ default: module.CategoryContextMenu })))
const CommandPalette = lazy(() => import('./components/overlays/CommandPalette.jsx').then((module) => ({ default: module.CommandPalette })))
const Dialog = lazy(() => import('./components/overlays/Dialog.jsx').then((module) => ({ default: module.Dialog })))
const EntryContextMenu = lazy(() => import('./components/overlays/EntryContextMenu.jsx').then((module) => ({ default: module.EntryContextMenu })))
const ShareDialog = lazy(() => import('./components/overlays/ShareDialog.jsx').then((module) => ({ default: module.ShareDialog })))
const RecoveryKitDialog = lazy(() => import('./components/overlays/RecoveryKitDialog.jsx').then((module) => ({ default: module.RecoveryKitDialog })))
const ImportPreviewDialog = lazy(() => import('./components/overlays/ImportPreviewDialog.jsx').then((module) => ({ default: module.ImportPreviewDialog })))
const EntryDrawer = lazy(() => import('./components/vault/EntryDrawer.jsx').then((module) => ({ default: module.EntryDrawer })))
const EntryDetail = lazy(() => import('./components/vault/EntryDetail.jsx').then((module) => ({ default: module.EntryDetail })))
const SettingsView = lazy(() => import('./components/settings/SettingsView.jsx').then((module) => ({ default: module.SettingsView })))
const VaultWorkspace = lazy(() => import('./components/vault/VaultWorkspace.jsx').then((module) => ({ default: module.VaultWorkspace })))

// Site officiel de Clave (adresse temporaire Cloudflare) : remplacez par le nom de domaine une fois acheté.
const SITE_URL = 'https://clave-site.clave-share.workers.dev'

const emptyBiometry ={ isAvailable: false, isEnabled: false, biometryType: 'None', error: null }
const defaultSystemLock = { supported: false, onSessionLock: true, onSleep: true }
const defaultScreenProtection = { supported: false, enabled: true }
const emptyActivityItems = []
const SLEEP_GAP_THRESHOLD_MS = 5000
// Serveur de partage officiel (cloudflare-worker/) : le partage marche sans configuration.
const DEFAULT_SHARE_SERVER = 'https://clave-share.clave-share.workers.dev'

function storedDelay(name, allowed, fallback) {
  const value = localStorage.getItem(name)
  return allowed.find((delay) => String(delay) === value) ?? fallback
}

function useEventCallback(callback) {
  const callbackRef = useRef(callback)
  callbackRef.current = callback
  return useCallback((...args) => callbackRef.current(...args), [])
}

function updateErrorMessage(cause) {
  const message = errorMessage(cause, 'La recherche de mise à jour est indisponible pour le moment.')
  if (/404|not found|latest\.json|manifest|valid release json|release json.*remote/i.test(message)) {
    return 'Aucune mise à jour publiée pour le moment.'
  }
  return message
}

export function App() {
  const reduced = useReducedMotion()
  const toastTimer = useRef()
  const inactivityTimer = useRef()
  const biometricResetTimer = useRef()
  const sessionGeneration = useRef(0)
  const activityRequestGeneration = useRef({ history: 0, trash: 0 })
  const lastHeartbeat = useRef(Date.now())
  const importInputRef = useRef(null)
  const browserImportInputRef = useRef(null)
  const [phase, setPhase] = useState('loading')
  const [screen, setScreen] = useState('vault')
  const [configured, setConfigured] = useState(true)
  const [recoveryAvailable, setRecoveryAvailable] = useState(false)
  const [recoveryKit, setRecoveryKit] = useState(null)
  const [systemLock, setSystemLock] = useState(defaultSystemLock)
  const [screenProtection, setScreenProtection] = useState(defaultScreenProtection)
  const [biometry, setBiometry] = useState(emptyBiometry)
  const [biometricState, setBiometricState] = useState('idle')
  const [vault, dispatch] = useReducer(vaultReducer, initialVaultState)
  const report = useVaultHealth(vault.categories, phase === 'unlocked')
  const [drawer, setDrawer] = useState(null)
  const [entryMenu, setEntryMenu] = useState(null)
  const [shareTarget, setShareTarget] = useState(null)
  const [settingsSection, setSettingsSection] = useState('security')
  const [categoryMenu, setCategoryMenu] = useState(null)
  const [categoryDialog, setCategoryDialog] = useState(null)
  const [entryToDelete, setEntryToDelete] = useState(null)
  const [backupDialog, setBackupDialog] = useState(null)
  const [importPreview, setImportPreview] = useState([])
  const [commandOpen, setCommandOpen] = useState(false)
  const [activityItems, setActivityItems] = useState({ history: [], trash: [] })
  const [toast, setToast] = useState('')
  const [version, setVersion] = useState('')
  const [updateStatus, setUpdateStatus] = useState('Version installée.')
  const [pendingUpdate, setPendingUpdate] = useState(null)
  const [autofill, setAutofill] = useState({ enabled: false, running: false, port: 32191, tokenPreview: '', desktopEnabled: false, desktopSupported: false, desktopNeedsPermission: false, desktopPlatform: '' })
  const [preferences, setPreferences] = useState(() => ({
    autoLockDelay: storedDelay('clave-auto-lock-delay', [0, 60_000, 300_000, 600_000, 1_800_000], 300_000),
    clipboardDelay: storedDelay('clave-clipboard-clear-delay', [0, 30_000, 60_000, 120_000], 30_000),
    showToolbarLock: localStorage.getItem('clave-show-toolbar-lock') !== 'false',
    darkMode: localStorage.getItem('clave-dark-mode') !== 'false',
    autoTheme: localStorage.getItem('clave-auto-theme') === 'true',
    lockHotkey: localStorage.getItem('clave-lock-hotkey') || '',
    shareServer: localStorage.getItem('clave-share-server') || '',
    // Ceux qui avaient déjà saisi un serveur le gardent.
    shareCustomServer: localStorage.getItem('clave-share-custom') === null
      ? Boolean(localStorage.getItem('clave-share-server'))
      : localStorage.getItem('clave-share-custom') === 'true',
  }))
  const effectiveShareServer = preferences.shareCustomServer ? preferences.shareServer : DEFAULT_SHARE_SERVER
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  // Le fond de la fenêtre suit le thème : pas de flash clair au lancement ni
  // derrière les modales.
  // En mode automatique, le thème bascule à 7 h (clair) et à 19 h (sombre).
  const [clock, setClock] = useState(() => Date.now())
  useEffect(() => {
    if (!preferences.autoTheme) return undefined
    const timer = setTimeout(() => setClock(Date.now()), msUntilNextSwitch())
    return () => clearTimeout(timer)
  }, [preferences.autoTheme, clock])
  const darkMode = resolveDarkMode(preferences)

  useEffect(() => {
    const theme = darkMode ? 'dark' : 'light'
    document.documentElement.dataset.theme = theme
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', darkMode ? '#0a0d0c' : '#f6f7f6')
  }, [darkMode])

  useEffect(() => {
    let active = true

    async function initialize() {
      const session = sessionGeneration.current
      try {
        const [auth, biometricStatus] = await Promise.all([
          tauri.invoke('auth_status'),
          tauri.invoke('biometrie_status').catch((cause) => ({ ...emptyBiometry, error: errorMessage(cause, 'Statut biométrique illisible.') })),
        ])
        if (!active || !isCurrentSession(session)) return
        setConfigured(auth.configured)
        setRecoveryAvailable(Boolean(auth.recovery_configured))
        setBiometry(biometricStatus || emptyBiometry)
        if (auth.unlocked) {
          const data = await tauri.invoke('charger').catch(async (cause) => {
            if (active) await closeNativeSession(session)
            throw cause
          })
          if (active && isCurrentSession(session)) {
            dispatch({ type: 'load', categories: data })
            setPhase('unlocked')
          }
        } else {
          setPhase('locked')
        }
      } catch (cause) {
        if (!active) return
        setError(errorMessage(cause, 'Le coffre ne peut pas démarrer.'))
        setPhase('locked')
      }
    }

    initialize()
    return () => { active = false }
  }, [])

  useEffect(() => {
    function onCommandShortcut(event) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' && phase === 'unlocked') {
        event.preventDefault()
        setCommandOpen(true)
      }
    }
    document.addEventListener('keydown', onCommandShortcut)
    return () => document.removeEventListener('keydown', onCommandShortcut)
  }, [phase])

  useEffect(() => {
    if (phase !== 'unlocked') return undefined

    let active = true
    let stopListening = () => {}

    const session = sessionGeneration.current
    tauri.listen('vault-changed', async () => {
      try {
        const refreshed = await refreshVaultFromExternalChange({
          phase,
          invoke: tauri.invoke,
          isCurrent: () => active && isCurrentSession(session),
          dispatch,
        })
        if (active && refreshed) showToast('Accès enregistré depuis le navigateur.')
      } catch (cause) {
        if (active) showToast(errorMessage(cause, 'Le coffre n’a pas pu être actualisé.'))
      }
    }).then((unlisten) => {
      if (active) stopListening = unlisten
      else unlisten()
    }).catch(() => {})

    return () => {
      active = false
      stopListening()
    }
  }, [phase])

  useEffect(() => {
    let active = true
    let stopListening = () => {}

    // Écouter aussi pendant l’authentification et le chargement du coffre.
    // Le coffre est déjà fermé côté Rust : on efface l'état de l'interface.
    tauri.listen('system-locked', () => {
      if (active) lockVault()
    }).then((unlisten) => {
      if (active) stopListening = unlisten
      else unlisten()
    }).catch(() => {})

    return () => {
      active = false
      stopListening()
    }
  }, [])

  useEffect(() => {
    if (phase !== 'unlocked') return undefined

    let active = true
    let stopListening = () => {}

    // Barre de menus macOS : Réglages… (⌘,), Rechercher… (⌘K), Verrouiller (⇧⌘L).
    tauri.listen('menu-action', ({ payload }) => {
      if (!active) return
      if (payload === 'settings') openSettings()
      else if (payload === 'search') setCommandOpen(true)
      else if (payload === 'lock') lockVault()
    }).then((unlisten) => {
      if (active) stopListening = unlisten
      else unlisten()
    }).catch(() => {})

    return () => {
      active = false
      stopListening()
    }
  }, [phase])

  useEffect(() => () => {
    clearTimeout(toastTimer.current)
    clearTimeout(biometricResetTimer.current)
  }, [])

  useEffect(() => {
    if (phase !== 'unlocked') return undefined
    lastHeartbeat.current = Date.now()

    function verifyHeartbeat() {
      const now = Date.now()
      if (now - lastHeartbeat.current > SLEEP_GAP_THRESHOLD_MS) {
        lockVault()
        return
      }
      lastHeartbeat.current = now
    }

    function onVisibilityChange() {
      if (document.visibilityState === 'visible') verifyHeartbeat()
    }

    const interval = setInterval(verifyHeartbeat, 1000)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [phase])

  useEffect(() => {
    if (phase !== 'unlocked') return undefined
    const session = sessionGeneration.current
    const delaiMs = preferences.autoLockDelay
    let lastActivityAt = Date.now()
    let lastSignalAt = lastActivityAt
    function signalActivity() {
      tauri.invoke('signaler_activite', { delaiMs }).catch(() => {
        if (isCurrentSession(session)) lockVault()
      })
    }
    signalActivity()
    if (delaiMs === 0) return undefined
    function verifyInactivity() {
      const remaining = preferences.autoLockDelay - (Date.now() - lastActivityAt)
      if (remaining <= 0) {
        lockVault()
        return
      }
      inactivityTimer.current = setTimeout(verifyInactivity, remaining)
    }

    function registerActivity(event) {
      if (!event.isTrusted) return
      lastActivityAt = Date.now()
      if (lastActivityAt - lastSignalAt >= 500) {
        lastSignalAt = lastActivityAt
        signalActivity()
      }
    }

    const events = ['pointerdown', 'keydown', 'wheel']
    events.forEach((eventName) => document.addEventListener(eventName, registerActivity, { passive: true }))
    inactivityTimer.current = setTimeout(verifyInactivity, preferences.autoLockDelay)
    return () => {
      clearTimeout(inactivityTimer.current)
      events.forEach((eventName) => document.removeEventListener(eventName, registerActivity))
    }
  }, [phase, preferences.autoLockDelay])

  useEffect(() => {
    if (phase !== 'unlocked' || !preferences.lockHotkey) return undefined
    function onHotkey(event) {
      const pressed = hotkeyFromEvent(event)
      if (pressed === preferences.lockHotkey) {
        event.preventDefault()
        lockVault()
      }
    }
    document.addEventListener('keydown', onHotkey)
    return () => document.removeEventListener('keydown', onHotkey)
  }, [phase, preferences.lockHotkey])

  function showToast(message) {
    setToast(message)
    clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(''), 3200)
  }

  function isCurrentSession(token) {
    return token === sessionGeneration.current
  }

  async function closeNativeSession(session) {
    // Réessayer tant que cette session attend la confirmation native.
    while (isCurrentSession(session)) {
      try {
        const status = await tauri.invoke('lock')
        if (status?.unlocked) throw new Error('Verrouillage non confirmé.')
        return
      } catch {
        if (!isCurrentSession(session)) return
        setError('Verrouillage en attente de confirmation. Nouvelle tentative…')
        await new Promise((resolve) => setTimeout(resolve, 500))
      }
    }
  }

  async function openVault(session, status) {
    if (!isCurrentSession(session)) return false
    const data = await tauri.invoke('charger', { ouverture: status?.ouverture ?? null })
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Chargement du coffre impossible.')
    if (!isCurrentSession(session)) return false
    if (status?.ouverture) {
      await tauri.invoke('signaler_activite', { ouverture: status.ouverture, delaiMs: 300_000 })
      if (!isCurrentSession(session)) return false
    }
    sessionGeneration.current += 1
    dispatch({ type: 'load', categories: data })
    setScreen('vault')
    setBusy(false)
    setPhase('unlocked')
    return true
  }

  async function authenticateWithPassword(password) {
    const session = sessionGeneration.current
    setBusy(true)
    setError('')
    try {
      if (configured) {
        const result = await tauri.invoke('unlock', { password })
        if (!await openVault(session, result)) return
        if (!recoveryAvailable) showToast('Créez votre kit de secours dans Paramètres › Sécurité.')
      } else {
        const result = await tauri.invoke('setup_master_password', { password })
        if (!isCurrentSession(session)) return
        setConfigured(true)
        if (!await openVault(session, result)) return
        if (result?.recoveryKey) {
          setRecoveryAvailable(true)
          setRecoveryKit({ key: result.recoveryKey, mode: 'setup' })
        }
      }
    } catch (cause) {
      await closeNativeSession(session)
      if (!isCurrentSession(session)) return
      setError(errorMessage(cause, 'Mot de passe incorrect.'))
    } finally {
      if (isCurrentSession(session)) setBusy(false)
    }
  }

  async function recoverWithKey(recoveryKey, newPassword) {
    const session = sessionGeneration.current
    setBusy(true)
    setError('')
    try {
      const result = await tauri.invoke('recuperer_coffre', { cleRecuperation: recoveryKey, nouveauPassword: newPassword })
      setBiometry(await tauri.invoke('biometrie_status').catch(() => emptyBiometry))
      if (!await openVault(session, result)) return
      showToast('Coffre récupéré. Le nouveau mot de passe maître est actif.')
    } catch (cause) {
      await closeNativeSession(session)
      if (!isCurrentSession(session)) return
      setError(errorMessage(cause, 'Clé de récupération incorrecte.'))
    } finally {
      if (isCurrentSession(session)) setBusy(false)
    }
  }

  async function authenticateWithBiometry() {
    const session = sessionGeneration.current
    if (busy) return
    clearTimeout(biometricResetTimer.current)
    setBusy(true)
    setError('')
    setBiometricState('scanning')
    try {
      const result = await tauri.invoke('deverrouiller_biometrie')
      if (!isCurrentSession(session)) return
      setBiometricState('success')
      if (!reduced) await new Promise((resolve) => setTimeout(resolve, 350))
      if (!await openVault(session, result)) return
    } catch (cause) {
      await closeNativeSession(session)
      if (!isCurrentSession(session)) return
      setError(errorMessage(cause, 'Authentification non confirmée.'))
      setBiometricState('failure')
      biometricResetTimer.current = setTimeout(() => setBiometricState('idle'), 900)
    } finally {
      if (isCurrentSession(session)) setBusy(false)
    }
  }

  async function saveEntry(form) {
    const session = sessionGeneration.current
    const category = drawer.category
    const index = drawer.index
    const payload = {
      categorie: category,
      plateforme: form.plateforme.trim(),
      email: form.email.trim(),
      mdp: form.mdp,
      site: normalizeSiteUrl(form.site) || form.site.trim(),
      notes: form.notes,
      totpSecret: form.totp_secret?.trim() ?? null,
      iconUrl: form.icon_url || '',
      tags: normalizeTags(form.tags || []),
    }

    try {
      await tauri.invoke(index == null ? 'ajouter' : 'modifier',
        index == null ? payload : { ...payload, index, reference: drawer.entry.reference })
      if (!isCurrentSession(session)) return
      setDrawer(null)
      const next = await tauri.invoke('charger')
      if (!isCurrentSession(session)) return
      dispatch({ type: 'load', categories: next })
      dispatch({ type: 'select-entry', entry: { category, index: index ?? next[category].length - 1 } })
      showToast(index == null ? 'Accès ajouté.' : 'Accès modifié.')
    } catch (cause) {
      if (isCurrentSession(session)) showToast(errorMessage(cause))
    }
  }

  async function generatePassword(options) {
    try {
      return generateSecurePassword(options)
    } catch (cause) {
      showToast(errorMessage(cause, 'Le mot de passe n’a pas pu être généré.'))
      return ''
    }
  }

  async function deleteEntry(target) {
    const session = sessionGeneration.current
    setEntryMenu(null)
    setDrawer(null)
    setShareTarget(null)
    dispatch({ type: 'select-entry', entry: null })
    setCommandOpen(false)
    try {
      const result = await tauri.invoke('supprimer_acces', { categorie: target.category, index: target.index })
      if (!isCurrentSession(session)) return
      if (result && typeof result === 'object') {
        dispatch({ type: 'load', categories: result })
      } else {
        const entries = vault.categories[target.category].filter((_, index) => index !== target.index)
        dispatch({ type: 'load', categories: { ...vault.categories, [target.category]: entries } })
      }
      showToast('Accès placé dans la corbeille.')
    } catch (cause) {
      showToast(errorMessage(cause))
    }
  }

  async function toggleFavorite(target) {
    const session = sessionGeneration.current
    const favorite = !target.favorite
    try {
      const result = await tauri.invoke('definir_favori', { categorie: target.category, index: target.index, favorite })
      if (!isCurrentSession(session)) return
      if (result && typeof result === 'object') {
        dispatch({ type: 'load', categories: result })
      } else {
        const entries = vault.categories[target.category].map((entry, index) => index === target.index ? { ...entry, favorite } : entry)
        dispatch({ type: 'load', categories: { ...vault.categories, [target.category]: entries } })
      }
    } catch (cause) {
      showToast(errorMessage(cause))
    }
  }

  async function copySecure(value, message) {
    if (!value) return
    const session = sessionGeneration.current
    try {
      await tauri.invoke('copier_texte', { texte: value, delaiMs: preferences.clipboardDelay })
      if (!isCurrentSession(session)) return false
      showToast(message)
      return true
    } catch (cause) {
      if (isCurrentSession(session)) showToast(errorMessage(cause, 'Le presse-papiers est indisponible.'))
      return false
    }
  }

  async function copyStored(entry, totp = false) {
    const session = sessionGeneration.current
    try {
      const remaining = await tauri.invoke(totp ? 'copier_totp' : 'copier_mot_de_passe', {
        cible: targetOf(entry), delaiMs: preferences.clipboardDelay,
      })
      if (!isCurrentSession(session)) return false
      showToast(totp ? `Code temporaire copié · ${remaining}s` : 'Mot de passe copié.')
      return true
    } catch (cause) {
      if (isCurrentSession(session)) showToast(errorMessage(cause, 'Le presse-papiers est indisponible.'))
      return false
    }
  }

  async function createCategory() {
    const session = sessionGeneration.current
    const category = categoryDialog?.value?.trim()
    if (!category) return
    if (Object.hasOwn(vault.categories, category)) {
      showToast('Cette catégorie existe déjà.')
      return
    }
    try {
      await tauri.invoke('ajouter_categorie', { categorie: category })
      if (!isCurrentSession(session)) return
      dispatch({ type: 'load', categories: { ...vault.categories, [category]: [] } })
      dispatch({ type: 'select-category', category })
      setCategoryDialog(null)
      showToast('Catégorie créée.')
    } catch (cause) {
      showToast(errorMessage(cause))
    }
  }

  async function renameCategory() {
    const session = sessionGeneration.current
    const oldName = categoryDialog?.category
    const newName = categoryDialog?.value?.trim()
    if (!oldName || !newName) return
    if (newName !== oldName && Object.hasOwn(vault.categories, newName)) {
      showToast('Cette catégorie existe déjà.')
      return
    }
    try {
      if (newName !== oldName) {
        await tauri.invoke('renommer_categorie', { ancienNom: oldName, nouveauNom: newName })
        if (!isCurrentSession(session)) return
        const next = await tauri.invoke('charger')
        if (!isCurrentSession(session)) return
        dispatch({ type: 'load', categories: next })
        if (vault.activeCategory === oldName) queueMicrotask(() => dispatch({ type: 'select-category', category: newName }))
        showToast('Catégorie renommée.')
      }
      setCategoryDialog(null)
    } catch (cause) {
      showToast(errorMessage(cause))
    }
  }

  async function deleteCategory() {
    const session = sessionGeneration.current
    const category = categoryDialog?.category
    if (!category) return
    try {
      const result = await tauri.invoke('supprimer_categorie', { categorie: category })
      if (!isCurrentSession(session)) return
      const fallback = { ...vault.categories }
      delete fallback[category]
      if (!Object.keys(fallback).length) fallback.Perso = []
      dispatch({ type: 'load', categories: result && typeof result === 'object' ? result : fallback })
      setCategoryDialog(null)
      showToast('Catégorie supprimée.')
    } catch (cause) {
      showToast(errorMessage(cause))
    }
  }

  async function lockVault() {
    invalidateSecrets()
    sessionGeneration.current += 1
    const lockSession = sessionGeneration.current
    clearTimeout(toastTimer.current)
    clearTimeout(inactivityTimer.current)
    clearTimeout(biometricResetTimer.current)
    setDrawer(null)
    setShareTarget(null)
    setEntryMenu(null)
    setCategoryMenu(null)
    setCategoryDialog(null)
    setEntryToDelete(null)
    setBackupDialog(null)
    setImportPreview([])
    setRecoveryKit(null)
    setAutofill((current) => ({ ...current, tokenPreview: '' }))
    setCommandOpen(false)
    activityRequestGeneration.current.history += 1
    activityRequestGeneration.current.trash += 1
    setActivityItems({ history: [], trash: [] })
    setToast('')
    setError('')
    setPendingUpdate(null)
    setScreen('vault')
    dispatch({ type: 'reset' })
    setConfigured(true)
    setBiometricState('idle')
    setPhase('locked')

    setBusy(true)
    const closing = closeNativeSession(lockSession)
    await closing
    if (isCurrentSession(lockSession)) {
      setBusy(false)
      setError('')
    }
  }

  async function shareEntry(entry, options) {
    const session = sessionGeneration.current
    try {
      const result = await tauri.invoke('partager_acces', {
        categorie: entry.category,
        index: entry.index,
        reference: entry.reference,
        serveur: effectiveShareServer,
        options,
      })
      return isCurrentSession(session) ? result : null
    } catch (cause) {
      return { error: errorMessage(cause, 'Le lien de partage n’a pas pu être créé.') }
    }
  }

  function updatePreference(name, value) {
    setPreferences((current) => ({ ...current, [name]: value }))
    const storageKeys = {
      autoLockDelay: 'clave-auto-lock-delay',
      clipboardDelay: 'clave-clipboard-clear-delay',
      showToolbarLock: 'clave-show-toolbar-lock',
      darkMode: 'clave-dark-mode',
      autoTheme: 'clave-auto-theme',
      lockHotkey: 'clave-lock-hotkey',
      shareServer: 'clave-share-server',
      shareCustomServer: 'clave-share-custom',
    }
    localStorage.setItem(storageKeys[name], String(value))
  }

  async function openSettings(section = 'security') {
    const session = sessionGeneration.current
    setSettingsSection(section)
    setScreen('settings')
    try {
      setVersion(await tauri.app.getVersion())
    } catch (_) {
      setVersion('')
    }
    try {
      const status = await tauri.invoke('autofill_status')
      if (!isCurrentSession(session)) return
      setAutofill(status)
    } catch (_) {
      setAutofill((current) => ({ ...current, running: false }))
    }
    try {
      setSystemLock({ ...defaultSystemLock, ...(await tauri.invoke('verrouillage_systeme_status')) })
    } catch (_) {
      setSystemLock(defaultSystemLock)
    }
    try {
      setScreenProtection({ ...defaultScreenProtection, ...(await tauri.invoke('protection_ecran_status')) })
    } catch (_) {
      setScreenProtection(defaultScreenProtection)
    }
    try {
      const auth = await tauri.invoke('auth_status')
      setRecoveryAvailable(Boolean(auth?.recovery_configured))
    } catch (_) {
      // Statut indicatif uniquement.
    }
  }

  async function handleSettingsAction(type, payload) {
    const session = sessionGeneration.current
    try {
      switch (type) {
        case 'lock': await lockVault(); break
        case 'feedback': showToast(payload); break
        case 'enable-biometry': {
          const status = await tauri.invoke('activer_biometrie', { password: payload })
          setBiometry(status)
          showToast('Déverrouillage rapide activé.')
          break
        }
        case 'disable-biometry': {
          const status = await tauri.invoke('desactiver_biometrie')
          setBiometry(status)
          showToast('Déverrouillage rapide désactivé.')
          break
        }
        case 'change-password': {
          await tauri.invoke('changer_mot_de_passe_maitre', { ancienPassword: payload.old, nouveauPassword: payload.next })
          const nextBiometry = await tauri.invoke('biometrie_status').catch(() => biometry)
          setBiometry(nextBiometry)
          showToast(biometry.isEnabled && !nextBiometry.isEnabled
            ? 'Mot de passe modifié. Réactivez le déverrouillage rapide.'
            : 'Mot de passe maître modifié.')
          break
        }
        case 'open-website': {
          try {
            await tauri.openUrl(SITE_URL)
          } catch (cause) {
            showToast(errorMessage(cause, 'Le site n’a pas pu être ouvert.'))
          }
          break
        }
        case 'check-update': {
          setUpdateStatus('Recherche en cours…')
          const update = await tauri.updater.check()
          setPendingUpdate(update)
          setUpdateStatus(update ? `Version ${update.version} disponible.` : 'Clave est à jour.')
          break
        }
        case 'install-update':
          if (pendingUpdate) {
            setUpdateStatus('Installation de la mise à jour…')
            await pendingUpdate.downloadAndInstall()
            await tauri.process.relaunch()
          }
          break
        case 'record-hotkey': {
          showToast('Appuyez sur les touches à utiliser pour verrouiller.')
          document.addEventListener('keydown', function capture(event) {
            event.preventDefault()
            // Les touches de modification seules ne terminent pas la capture.
            if (isModifierOnly(event)) return
            document.removeEventListener('keydown', capture)
            const value = hotkeyFromEvent(event)
            if (isReservedHotkey(value)) {
              showToast(`${displayHotkey(value)} est réservé par macOS. Choisissez une autre combinaison.`)
              return
            }
            updatePreference('lockHotkey', value)
          })
          break
        }
        case 'export': setBackupDialog({ mode: 'export' }); break
        case 'import': importInputRef.current?.click(); break
        case 'browser-import': browserImportInputRef.current?.click(); break
        case 'set-autofill-enabled': {
          const status = await tauri.invoke('set_autofill_enabled', { enabled: payload })
          if (!isCurrentSession(session)) return
          setAutofill(status)
          showToast(payload ? 'Remplissage automatique activé.' : 'Remplissage automatique désactivé.')
          break
        }
        case 'refresh-desktop-permission': {
          const status = await tauri.invoke('autofill_status')
          if (!isCurrentSession(session)) return
          setAutofill(status)
          showToast(status.desktopNeedsPermission ? 'Autorisation toujours requise.' : 'Autorisation accordée.')
          break
        }
        case 'set-desktop-autofill-enabled': {
          const status = await tauri.invoke('set_desktop_autofill_enabled', { enabled: payload })
          if (!isCurrentSession(session)) return
          setAutofill(status)
          if (payload && status.desktopNeedsPermission) {
            showToast('Autorisez Clave dans Réglages Système › Confidentialité et sécurité › Accessibilité.')
            break
          }
          showToast(payload ? 'Suggestions activées dans les applications de bureau.' : 'Suggestions désactivées dans les applications de bureau.')
          break
        }
        case 'set-system-lock': {
          const status = await tauri.invoke('definir_verrouillage_systeme', { onSessionLock: payload.onSessionLock, onSleep: payload.onSleep })
          setSystemLock({ ...defaultSystemLock, ...status })
          showToast('Verrouillage automatique mis à jour.')
          break
        }
        case 'set-screen-protection': {
          const status = await tauri.invoke('definir_protection_ecran', { enabled: payload })
          setScreenProtection({ ...defaultScreenProtection, ...status })
          showToast(payload ? 'Clave est masqué des captures d’écran.' : 'Clave est de nouveau visible dans les captures d’écran.')
          break
        }
        case 'create-recovery-kit': {
          const key = await tauri.invoke('creer_cle_recuperation', { password: payload })
          if (!isCurrentSession(session)) return
          setRecoveryKit({ key, mode: recoveryAvailable ? 'regenerated' : 'setup' })
          setRecoveryAvailable(true)
          return true
        }
        case 'copy-autofill-token':
          await tauri.invoke('copier_code_liaison')
          if (isCurrentSession(session)) showToast('Code de liaison copié. Effacement demandé dans 30 s.')
          break
        case 'rotate-autofill-token': {
          const status = await tauri.invoke('rotate_autofill_token')
          if (!isCurrentSession(session)) return
          setAutofill(status)
          showToast('Nouveau code créé. Collez-le à nouveau dans l’extension.')
          break
        }
        default: break
      }
    } catch (cause) {
      const message = type === 'check-update' || type === 'install-update'
        ? updateErrorMessage(cause)
        : errorMessage(cause)
      showToast(message)
      setUpdateStatus(message)
    }
  }

  async function confirmBackup(password) {
    const session = sessionGeneration.current
    try {
      if (backupDialog.mode === 'export') {
        const content = await tauri.invoke('exporter', { password })
        if (!isCurrentSession(session)) return
        const blob = new Blob([content], { type: 'application/json' })
        const url = URL.createObjectURL(blob)
        try {
          const link = document.createElement('a')
          link.href = url
          link.download = `clave-backup-${new Date().toISOString().slice(0, 10)}.json`
          link.click()
        } finally {
          URL.revokeObjectURL(url)
        }
        showToast('Sauvegarde créée.')
      } else {
        const data = await tauri.invoke('importer', { password, backupJson: backupDialog.content })
        if (!isCurrentSession(session)) return
        dispatch({ type: 'load', categories: data })
        setScreen('vault')
        showToast('Sauvegarde importée.')
      }
      setBackupDialog(null)
    } catch (cause) {
      showToast(errorMessage(cause))
    }
  }

  async function onBackupFile(event) {
    const session = sessionGeneration.current
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    if (file.size > MAX_IMPORT_BYTES) {
      showToast('Le fichier dépasse la limite de 32 Mio.')
      return
    }
    const content = await file.text()
    if (isCurrentSession(session)) setBackupDialog({ mode: 'import', content })
  }

  async function onBrowserImportFile(event) {
    const session = sessionGeneration.current
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    if (file.size > MAX_IMPORT_BYTES) {
      showToast('Le fichier dépasse la limite de 32 Mio.')
      return
    }
    try {
      const csvText = await file.text()
      if (!isCurrentSession(session)) return
      const entries = await tauri.invoke('previsualiser_import', { csvText })
      if (!isCurrentSession(session)) return
      const detectedEntries = entries || []
      if (!detectedEntries.length) {
        showToast('Aucun mot de passe détecté dans ce fichier.')
        return
      }
      setImportPreview(detectedEntries)
    } catch (cause) {
      showToast(errorMessage(cause, 'Import impossible. Vérifiez le fichier enregistré depuis votre navigateur ou votre application.'))
    }
  }

  async function confirmBrowserImport(entries) {
    const session = sessionGeneration.current
    try {
      const data = await tauri.invoke('importer_selection', { entries })
      if (!isCurrentSession(session)) return
      dispatch({ type: 'load', categories: data })
      setImportPreview([])
      setScreen('vault')
      showToast(`${entries.length} accès importé${entries.length > 1 ? 's' : ''}.`)
    } catch (cause) {
      showToast(errorMessage(cause))
    }
  }

  async function handleVaultAction(type, payload) {
    switch (type) {
      case 'select-category': dispatch({ type, category: payload }); break
      case 'query': dispatch({ type: 'set-query', query: payload }); break
      case 'filter': dispatch({ type: 'set-filter', filter: payload }); break
      case 'view': {
        const session = sessionGeneration.current
        dispatch({ type: 'set-view', view: payload })
        if (payload === 'history' || payload === 'trash') {
          const request = ++activityRequestGeneration.current[payload]
          try {
            const command = payload === 'history' ? 'charger_historique' : 'charger_corbeille'
            const items = await tauri.invoke(command)
            if (isCurrentSession(session) && request === activityRequestGeneration.current[payload]) {
              setActivityItems((current) => ({ ...current, [payload]: items }))
            }
          } catch (cause) {
            if (isCurrentSession(session) && request === activityRequestGeneration.current[payload]) {
              setActivityItems((current) => ({ ...current, [payload]: [] }))
              showToast(errorMessage(cause))
            }
          }
        }
        break
      }
      case 'new-entry': {
        const session = sessionGeneration.current
        const entry = payload?.generate ? { mdp: await generatePassword() } : null
        if (!isCurrentSession(session)) break
        dispatch({ type: 'set-view', view: 'access' })
        dispatch({ type: 'select-entry', entry: null })
        setShareTarget(null)
        setDrawer({ category: vault.activeCategory, index: null, entry })
        break
      }
      case 'edit-entry':
        if (payload.category !== vault.activeCategory) dispatch({ type: 'select-category', category: payload.category })
        dispatch({ type: 'set-view', view: 'access' })
        dispatch({ type: 'select-entry', entry: payload })
        setShareTarget(null)
        setDrawer({ category: payload.category, index: payload.index, entry: payload })
        break
      case 'select-entry':
        setDrawer(null)
        setShareTarget(null)
        dispatch({ type: 'select-entry', entry: payload })
        if (payload) tauri.invoke('marquer_consulte', { categorie: payload.category, index: payload.index }).catch(() => {})
        break
      case 'share-entry': setDrawer(null); setShareTarget(payload); break
      case 'delete-entry': setEntryToDelete(payload); break
      case 'open-site': {
        // Uniquement une adresse http(s) normalisée, jamais la saisie brute.
        const site = normalizeSiteUrl(payload.site)
        if (site) await tauri.openUrl(site).catch(() => window.open(site, '_blank', 'noopener,noreferrer'))
        break
      }
      case 'change-password-on-site': {
        const session = sessionGeneration.current
        try {
          const url = await tauri.invoke('url_changement_mot_de_passe', { site: payload.site })
          if (!isCurrentSession(session)) break
          await tauri.openUrl(url)
          if (!isCurrentSession(session)) break
          await handleVaultAction('edit-entry', payload)
          showToast(url.includes('/.well-known/change-password')
            ? 'Le site est ouvert. Changez-y votre mot de passe, puis enregistrez le nouveau dans Clave.'
            : 'Ce site ne publie pas de page de changement : sa page d’accueil a été ouverte.')
        } catch (cause) {
          showToast(errorMessage(cause, 'Le site n’a pas pu être ouvert.'))
        }
        break
      }
      case 'entry-menu': setEntryMenu({ target: payload.entry, returnFocus: payload.event.currentTarget, position: { x: payload.event.clientX, y: payload.event.clientY } }); break
      case 'category-menu': setCategoryMenu({ target: payload.category, returnFocus: payload.event.currentTarget.querySelector('button'), position: { x: payload.event.clientX, y: payload.event.clientY } }); break
      case 'rename-category': setCategoryDialog({ type: 'rename', category: payload.category, value: payload.category }); break
      case 'favorite': await toggleFavorite(payload); break
      case 'totp': await copyStored(payload, true); break
      case 'copy-password': return copyStored(payload)
      case 'copy': return copySecure(payload.value, payload.message)
      case 'restore-history': {
        const session = sessionGeneration.current
        const result = await tauri.invoke('restaurer_historique', { index: payload })
        if (!isCurrentSession(session)) break
        dispatch({ type: 'load', categories: result })
        const items = await tauri.invoke('charger_historique')
        if (!isCurrentSession(session)) break
        setActivityItems((current) => ({ ...current, history: items }))
        showToast('Version restaurée.')
        break
      }
      case 'restore-trash': {
        const session = sessionGeneration.current
        const result = await tauri.invoke('restaurer_corbeille', { index: payload })
        if (!isCurrentSession(session)) break
        dispatch({ type: 'load', categories: result })
        const items = await tauri.invoke('charger_corbeille')
        if (!isCurrentSession(session)) break
        setActivityItems((current) => ({ ...current, trash: items }))
        showToast('Accès restauré.')
        break
      }
      case 'merge-duplicates': {
        const session = sessionGeneration.current
        try {
          const result = await tauri.invoke('fusionner_doublons', {
            categorieGardee: payload.keep.category,
            indexGarde: payload.keep.index,
            categorieRetiree: payload.drop.category,
            indexRetire: payload.drop.index,
          })
          if (!isCurrentSession(session)) break
          dispatch({ type: 'load', categories: result })
          showToast('Doublons fusionnés. L’autre entrée est dans la corbeille.')
        } catch (cause) {
          showToast(errorMessage(cause, 'La fusion a échoué.'))
        }
        break
      }
      case 'delete-trash': {
        const session = sessionGeneration.current
        await tauri.invoke('supprimer_corbeille', { index: payload })
        if (!isCurrentSession(session)) break
        activityRequestGeneration.current.history += 1
        setActivityItems({ history: [], trash: [] })
        const items = await tauri.invoke('charger_corbeille')
        if (!isCurrentSession(session)) break
        setActivityItems({ history: [], trash: items })
        showToast('Accès supprimé définitivement.')
        break
      }
      case 'empty-trash': {
        const session = sessionGeneration.current
        await tauri.invoke('vider_corbeille')
        if (!isCurrentSession(session)) break
        activityRequestGeneration.current.history += 1
        setActivityItems({ history: [], trash: [] })
        showToast('Corbeille vidée.')
        break
      }
      case 'add-category': setCategoryDialog({ type: 'create', value: '' }); break
      case 'open-settings': await openSettings(); break
      case 'lock': await lockVault(); break
      default: break
    }
  }

  async function handleCommandAction(action, entry) {
    if (!entry) return
    if (action === 'edit') {
      dispatch({ type: 'select-category', category: entry.category })
      dispatch({ type: 'select-entry', entry })
      setDrawer({ category: entry.category, index: entry.index, entry })
      setCommandOpen(false)
      tauri.invoke('marquer_consulte', { categorie: entry.category, index: entry.index }).catch(() => {})
      return
    }
    if (action === 'copy-password') {
      setCommandOpen(false)
      await copyStored(entry)
      return
    }
    if (action === 'copy-email') {
      setCommandOpen(false)
      await copySecure(entry.email, 'Identifiant copié.')
      return
    }
    if (action === 'totp') {
      setCommandOpen(false)
      await handleVaultAction('totp', entry)
      return
    }
    if (action === 'open-site') {
      // Uniquement une adresse http(s) normalisée, jamais la saisie brute.
      const site = normalizeSiteUrl(entry.site)
      if (site) {
        window.open(site, '_blank', 'noopener,noreferrer')
        setCommandOpen(false)
        tauri.invoke('marquer_consulte', { categorie: entry.category, index: entry.index }).catch(() => {})
      }
    }
  }

  // Précharge l'espace de travail pendant que l'écran de verrouillage est affiché :
  // au déverrouillage, il apparaît sans écran vide intermédiaire.
  useEffect(() => {
    if (phase !== 'locked') return
    const idle = window.requestIdleCallback || ((callback) => setTimeout(callback, 300))
    idle(() => {
      import('./components/vault/VaultWorkspace.jsx')
      import('./components/vault/EntryDetail.jsx')
    })
  }, [phase])

  const stableVaultAction = useEventCallback(handleVaultAction)
  const knownTags = useMemo(() => [...new Set(Object.values(vault.categories).flat().flatMap((entry) => entry.tags || []))].sort(), [vault.categories])
  const selectedEntry = vault.selected ? vault.categories[vault.selected.category]?.[vault.selected.index] : null
  const detailPane = drawer
    ? <EntryDrawer indicator={report?.indicators?.[drawer.entry?.reference]} key={`edit-${drawer.category}-${drawer.index ?? 'new'}`} open entry={drawer.entry} knownTags={knownTags} onClose={() => setDrawer(null)} onSave={saveEntry} onGenerate={generatePassword} />
    : selectedEntry
      ? <EntryDetail strength={report?.indicators?.[selectedEntry.reference]} key={selectedEntry.reference} entry={{ ...selectedEntry, category: vault.selected.category, index: vault.selected.index }} onAction={stableVaultAction} />
      : null
  const menuTarget = entryMenu?.target
  const commandEntries = useMemo(() => allEntries(vault.categories), [vault.categories])


  return (
    <div className="clave-app" data-testid="clave-app" data-theme={darkMode ? 'dark' : 'light'}>
      <AnimatePresence key={phase === 'locked' ? 'locked' : 'active'} mode="wait">
        {phase === 'loading' && <LaunchScreen key="launch" />}
        {phase === 'locked' && (
          <LockScreen
            key="lock"
            configured={configured}
            recoveryAvailable={recoveryAvailable}
            biometry={biometry}
            biometricState={biometricState}
            busy={busy}
            error={error}
            onPassword={authenticateWithPassword}
            onBiometry={authenticateWithBiometry}
            onRecover={recoverWithKey}
          />
        )}
        {phase === 'unlocked' && (
          <motion.div key="workspace" {...motionProps(reduced)}>
            <AnimatePresence mode="wait" initial={false}>
              {screen === 'vault' ? (
                <motion.div key="vault-screen" {...motionProps(reduced)}>
                  <Suspense fallback={null}>
                    <VaultWorkspace report={report} state={vault} activityItems={activityItems[vault.view] || emptyActivityItems} showToolbarLock={preferences.showToolbarLock} detail={detailPane} onAction={stableVaultAction} />
                  </Suspense>
                </motion.div>
              ) : (
                <Suspense key="settings-screen" fallback={null}>
                  <SettingsView
                    initialSection={settingsSection}
                    preferences={preferences}
                    darkMode={darkMode}
                    biometry={biometry}
                    version={version}
                    updateStatus={updateStatus}
                    updateAvailable={Boolean(pendingUpdate)}
                    autofill={autofill}
                    systemLock={systemLock}
                    screenProtection={screenProtection}
                    recoveryConfigured={recoveryAvailable}
                    onClose={() => setScreen('vault')}
                    onPreference={updatePreference}
                    onAction={handleSettingsAction}
                  />
                </Suspense>
              )}
            </AnimatePresence>
          </motion.div>
        )}
      </AnimatePresence>

      <Suspense fallback={null}>
      <EntryContextMenu
        target={menuTarget}
        position={entryMenu?.position || { x: 0, y: 0 }}
        returnFocus={entryMenu?.returnFocus}
        onClose={() => setEntryMenu(null)}
        onEdit={() => { handleVaultAction('edit-entry', menuTarget); setEntryMenu(null) }}
        onCopyPassword={() => { copyStored(menuTarget); setEntryMenu(null) }}
        onCopyEmail={() => { copySecure(menuTarget.email, 'Identifiant copié.'); setEntryMenu(null) }}
        onShare={() => { handleVaultAction('select-entry', menuTarget); setShareTarget(menuTarget); setEntryMenu(null) }}
        onDelete={() => { setEntryToDelete(menuTarget); setEntryMenu(null) }}
      />
      <CategoryContextMenu
        target={categoryMenu?.target}
        position={categoryMenu?.position || { x: 0, y: 0 }}
        returnFocus={categoryMenu?.returnFocus}
        onClose={() => setCategoryMenu(null)}
        onRename={() => { setCategoryDialog({ type: 'rename', category: categoryMenu.target, value: categoryMenu.target }); setCategoryMenu(null) }}
        onDelete={() => { setCategoryDialog({ type: 'delete', category: categoryMenu.target }); setCategoryMenu(null) }}
      />
      <Dialog
        modal
        open={Boolean(entryToDelete)}
        title="Supprimer cet accès ?"
        labelledBy="delete-entry-title"
        description={`Êtes-vous sûr de vouloir supprimer « ${entryToDelete?.plateforme || 'cet accès'} » ? Il sera placé dans la corbeille.`}
        onClose={() => setEntryToDelete(null)}
        actions={<><button className="secondary-button" id="cancel-delete-entry" type="button" onClick={() => setEntryToDelete(null)}>Annuler</button><button className="danger-button" id="confirm-delete-entry" type="button" onClick={() => { const target = entryToDelete; setEntryToDelete(null); deleteEntry(target) }}>Supprimer</button></>}
      />
      <Dialog
        modal
        open={categoryDialog?.type === 'create'}
        title="Nouvelle catégorie"
        labelledBy="create-category-title"
        onClose={() => setCategoryDialog(null)}
        actions={<><button className="secondary-button" id="cancel-create-category" type="button" onClick={() => setCategoryDialog(null)}>Annuler</button><button className="primary-button" id="confirm-create-category" type="button" disabled={!categoryDialog?.value?.trim()} onClick={createCategory}>Créer</button></>}
      >
        <label className="dialog-field"><span>Nom de la catégorie</span><input id="create-category-input" placeholder="Ex. Travail" maxLength={60} value={categoryDialog?.value || ''} onChange={(event) => setCategoryDialog((current) => ({ ...current, value: event.target.value }))} onKeyDown={(event) => { if (event.key === 'Enter') createCategory() }} autoFocus /></label>
      </Dialog>
      <Dialog
        open={categoryDialog?.type === 'rename'}
        title="Renommer la catégorie"
        labelledBy="rename-title"
        onClose={() => setCategoryDialog(null)}
        actions={<><button className="secondary-button" id="cancel-rename" type="button" onClick={() => setCategoryDialog(null)}>Annuler</button><button className="primary-button" id="confirm-rename" type="button" onClick={renameCategory}>Renommer</button></>}
      >
        <label className="dialog-field"><span>Nouveau nom</span><input id="rename-input" value={categoryDialog?.value || ''} onChange={(event) => setCategoryDialog((current) => ({ ...current, value: event.target.value }))} onKeyDown={(event) => { if (event.key === 'Enter') renameCategory() }} autoFocus /></label>
      </Dialog>
      <Dialog
        open={categoryDialog?.type === 'delete'}
        title="Supprimer cette catégorie ?"
        labelledBy="delete-title"
        description={`Les accès de « ${categoryDialog?.category || ''} » seront placés dans la corbeille.`}
        onClose={() => setCategoryDialog(null)}
        actions={<><button className="secondary-button" id="cancel-delete" type="button" onClick={() => setCategoryDialog(null)}>Annuler</button><button className="danger-button" id="confirm-delete" type="button" onClick={deleteCategory}>Supprimer</button></>}
      />
      <BackupDialog state={backupDialog} onClose={() => setBackupDialog(null)} onConfirm={confirmBackup} />
      <ImportPreviewDialog entries={importPreview} onClose={() => {
        if (importPreview[0]?.lot) tauri.invoke('annuler_import', { lot: importPreview[0].lot }).catch(() => {})
        setImportPreview([])
      }} onConfirm={confirmBrowserImport} />
      <ShareDialog
        key={shareTarget?.reference}
        target={shareTarget}
        server={effectiveShareServer}
        official={!preferences.shareCustomServer}
        onShare={shareEntry}
        onCopy={(url) => copySecure(url, 'Lien de partage copié.')}
        onConfigure={() => { setShareTarget(null); openSettings('sharing') }}
        onClose={() => setShareTarget(null)}
      />
      <RecoveryKitDialog kit={recoveryKit} onCopy={(key) => copySecure(key, 'Clé de récupération copiée.')} onFeedback={showToast} onClose={() => setRecoveryKit(null)} />
      </Suspense>
      <input ref={importInputRef} id="import-file" className="sr-only" type="file" accept="application/json,.json" onChange={onBackupFile} tabIndex="-1" />
      <input ref={browserImportInputRef} id="browser-import-file" className="sr-only" type="file" accept="text/csv,text/plain,application/json,application/xml,text/xml,.csv,.tsv,.txt,.json,.xml" onChange={onBrowserImportFile} tabIndex="-1" />
      <Suspense fallback={null}>
      <CommandPalette
        open={commandOpen}
        entries={commandEntries}
        onClose={() => setCommandOpen(false)}
        onAction={handleCommandAction}
      />
      </Suspense>
      <Toast message={toast} onDismiss={() => setToast('')} />
    </div>
  )
}
