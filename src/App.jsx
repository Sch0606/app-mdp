import { targetOf, invalidateSecrets } from './lib/vaultSecrets.js'
import { useVaultHealth } from './hooks/useVaultHealth.js'
import { useCloudAccount } from './hooks/useCloudAccount.js'
import { useCloudSync } from './hooks/useCloudSync.js'
import { useAppUpdates } from './hooks/useAppUpdates.js'
import { useUpdatePreview } from './dev/useUpdatePreview.js'
import { useWelcome } from './hooks/useWelcome.js'
import { TagColorsContext } from './hooks/useTagColor.js'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { Suspense, lazy, useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { LaunchScreen } from './components/auth/LaunchScreen.jsx'
import { LockScreen } from './components/auth/LockScreen.jsx'
import { Toast } from './components/overlays/Toast.jsx'
import { UpdateNotice } from './components/overlays/UpdateNotice.jsx'
import { tauri, errorMessage, unlockErrorMessage } from './lib/tauri.js'
import { refreshVaultFromExternalChange } from './lib/externalVaultSync.js'
import { readChoices, totalSteps } from './lib/welcome.js'
import { biometryMethodTitle } from './lib/biometry.js'
import { displayHotkey, hotkeyFromEvent, isModifierOnly, isReservedHotkey, isValidLockHotkey } from './lib/hotkeys.js'
import { motionProps } from './motion/presets.js'
import { initialVaultState, loadSnapshot, vaultReducer } from './state/vaultReducer.js'
import { msUntilNextSwitch, resolveDarkMode } from './lib/theme.js'
import { allEntries, generateSecurePassword, MAX_TAGS, normalizeSiteUrl, normalizeTags } from './lib/security.js'

const useUpdateNotice = import.meta.env.DEV ? useUpdatePreview : (updates) => updates
const CloudPairing = lazy(() => import('./components/cloud/CloudPairing.jsx').then((module) => ({ default: module.CloudPairing })))
const ExtensionCheckDialog = lazy(() => import('./components/overlays/ExtensionCheckDialog.jsx').then((module) => ({ default: module.ExtensionCheckDialog })))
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
const WelcomeIntro = lazy(() => import('./components/welcome/WelcomeIntro.jsx').then((module) => ({ default: module.WelcomeIntro })))
const WelcomeSteps = lazy(() => import('./components/welcome/WelcomeSteps.jsx').then((module) => ({ default: module.WelcomeSteps })))
const WelcomePassword = lazy(() => import('./components/welcome/WelcomePassword.jsx').then((module) => ({ default: module.WelcomePassword })))
const WelcomeKit = lazy(() => import('./components/welcome/WelcomeKit.jsx').then((module) => ({ default: module.WelcomeKit })))
const WelcomeRecap = lazy(() => import('./components/welcome/WelcomeRecap.jsx').then((module) => ({ default: module.WelcomeRecap })))
const SettingsView = lazy(() => import('./components/settings/SettingsView.jsx').then((module) => ({ default: module.SettingsView })))
const ProfileView = lazy(() => import('./components/settings/ProfileView.jsx').then((module) => ({ default: module.ProfileView })))
const VaultWorkspace = lazy(() => import('./components/vault/VaultWorkspace.jsx').then((module) => ({ default: module.VaultWorkspace })))

// Site officiel de Clave (adresse temporaire Cloudflare) : remplacez par le nom de domaine une fois acheté.
const SITE_URL = 'https://clave-site.clave-share.workers.dev'

const emptyBiometry ={ isAvailable: false, isEnabled: false, biometryType: 'None', error: null }
const defaultSystemLock = { supported: false, onSessionLock: true, onSleep: true }
const defaultScreenProtection = { supported: false, enabled: true }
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

export function App() {
  const reduced = useReducedMotion()
  const toastTimer = useRef()
  const inactivityTimer = useRef()
  const biometricResetTimer = useRef()
  const sessionGeneration = useRef(0)
  const activityRequestGeneration = useRef({ history: 0, trash: 0 })
  const permissionRequest = useRef(0)
  const lastHeartbeat = useRef(Date.now())
  const [phase, setPhase] = useState('loading')
  const [screen, setScreen] = useState('vault')
  const [configured, setConfigured] = useState(true)
  const [recoveryAvailable, setRecoveryAvailable] = useState(false)
  const [kitStatus, setKitStatus] = useState({})
  function recordKitStatus(auth) {
    setRecoveryAvailable(Boolean(auth?.recovery_configured))
    setKitStatus({ id: auth?.kit_id, warning: auth?.storage_warning })
  }
  const kitRequest = useRef(0)
  const stopHotkeyCapture = useRef(null)
  const [recoveryKit, setRecoveryKit] = useState(null)
  const welcome = useWelcome()
  // Mot de passe maître, gardé entre la création du coffre et la réponse
  // sur la biométrie, pour ne pas le redemander. Effacé aussitôt après, ou au verrouillage.
  const creationSecrets = useRef(null)
  const [hasCreationSecrets, setHasCreationSecrets] = useState(false)
  const [welcomeBiometry, setWelcomeBiometry] = useState({ busy: false, error: '' })
  // La synchronisation attend la fin des premiers pas : ses demandes s’affichent dans le coffre.
  const account = useCloudAccount(phase, showToast)
  const cloudSync = useCloudSync(phase, Boolean(recoveryKit) || welcome.active, account.revision)
  const { setRefreshError } = cloudSync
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
  const [backupDialog, setBackupDialog] = useState(null)
  const [extensionCheck, setExtensionCheck] = useState(null)
  const importRequest = useRef(0)
  const [importPreview, setImportPreview] = useState(null)
  const [commandOpen, setCommandOpen] = useState(false)
  const [profileTab, setProfileTab] = useState(null)
  const [activityItems, setActivityItems] = useState({ history: [], trash: [] })
  const [toast, setToast] = useState('')
  const updates = useAppUpdates(phase, configured)
  const notice = useUpdateNotice(updates)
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
        recordKitStatus(auth)
        setBiometry(biometricStatus || emptyBiometry)
        if (auth.unlocked) {
          const load = await tauri.invoke('charger').then(loadSnapshot).catch(async (cause) => {
            if (active) await closeNativeSession(session)
            throw cause
          })
          if (active && isCurrentSession(session)) {
            dispatch(load)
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
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' && phase === 'unlocked' && !welcome.active) {
        event.preventDefault()
        if (!profileTab) setCommandOpen(true)
      }
    }
    document.addEventListener('keydown', onCommandShortcut)
    return () => document.removeEventListener('keydown', onCommandShortcut)
  }, [phase, welcome.active, profileTab])

  const refreshOpenActivity = useEventCallback(async () => {
    if (vault.view === 'trash' || vault.view === 'history') await loadActivity(vault.view, true)
  })

  useEffect(() => {
    if (phase !== 'unlocked') return undefined

    let active = true
    let stopListening = () => {}

    const session = sessionGeneration.current
    tauri.listen('vault-changed', async (event) => {
      const cloud = event?.payload === 'cloud'
      const accountChanged = event?.payload === 'acces-clave'
      if (event?.payload === 'acces-clave-indisponible') {
        if (active && isCurrentSession(session)) showToast('Compte modifié. Vérifiez la fiche Clave, elle n’a pas pu être mise à jour.')
        return
      }
      try {
        const refreshed = await refreshVaultFromExternalChange({
          phase,
          invoke: tauri.invoke,
          isCurrent: () => active && isCurrentSession(session),
          dispatch,
        })
        if (!active || !refreshed) return
        if (cloud || accountChanged) await refreshOpenActivity()
        if (!active || !isCurrentSession(session)) return
        setRefreshError('')
        if (accountChanged) showToast('Fiche Clave mise à jour.')
        else if (!cloud) showToast('Accès enregistré depuis le navigateur.')
      } catch (cause) {
        if (!active || !isCurrentSession(session)) return
        if (cloud) setRefreshError('L’affichage du coffre n’a pas pu être actualisé. Verrouillez puis rouvrez le coffre.')
        else showToast(errorMessage(cause, 'Le coffre n’a pas pu être actualisé.'))
      }
    }).then((unlisten) => {
      if (active) stopListening = unlisten
      else unlisten()
    }).catch(() => {})

    return () => {
      active = false
      stopListening()
    }
  }, [phase, setRefreshError, refreshOpenActivity])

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
      else if (payload === 'search') {
        setProfileTab(null)
        setCommandOpen(true)
      }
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

  // Quitter les paramètres abandonne une capture de raccourci en cours.
  useEffect(() => {
    if (screen !== 'settings') stopHotkeyCapture.current?.()
  }, [screen])

  useEffect(() => {
    if (phase !== 'unlocked') return undefined
    let active = true
    let stopListening = () => {}
    // L’extension attend une preuve d’identité ; « null » annule la demande.
    tauri.listen('extension-verification', ({ payload }) => {
      if (active) setExtensionCheck(payload || null)
    }).then((unlisten) => {
      if (active) stopListening = unlisten
      else unlisten()
    }).catch(() => {})

    return () => {
      active = false
      stopListening()
      setExtensionCheck(null)
    }
  }, [phase])

  useEffect(() => () => {
    stopHotkeyCapture.current?.()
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
    if (phase !== 'unlocked' || !isValidLockHotkey(preferences.lockHotkey)) return undefined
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
    // Réessayer tant que Rust n’a pas confirmé le verrouillage de cette session.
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
    const load = loadSnapshot(await tauri.invoke('charger', { ouverture: status?.ouverture ?? null }))
    if (!isCurrentSession(session)) return false
    if (status?.ouverture) {
      await tauri.invoke('signaler_activite', { ouverture: status.ouverture, delaiMs: 300_000 })
      if (!isCurrentSession(session)) return false
    }
    sessionGeneration.current += 1
    if (status?.recovery_configured !== undefined) recordKitStatus(status)
    if (status?.recoveryKey) {
      setRecoveryAvailable(true)
      setRecoveryKit({ key: status.recoveryKey, mode: 'setup' })
    }
    dispatch(load)
    welcome.opened()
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
        if (welcome.stage === 'steps' && canOfferBiometry) {
          creationSecrets.current = { password }
          setHasCreationSecrets(true)
        }
        welcome.created(canOfferBiometry)
        if (!await openVault(session, result)) return
      }
    } catch (cause) {
      await closeNativeSession(session)
      if (!isCurrentSession(session)) return
      forgetCreationSecrets()
      setError(configured ? unlockErrorMessage(cause) : errorMessage(cause, 'Création du coffre impossible.'))
    } finally {
      if (isCurrentSession(session)) setBusy(false)
    }
  }

  function forgetCreationSecrets() {
    creationSecrets.current = null
    setHasCreationSecrets(false)
    setWelcomeBiometry({ busy: false, error: '' })
  }

  function leaveBiometry() {
    forgetCreationSecrets()
    welcome.setStep('fill')
  }

  // Rust referme le coffre après l’activation. Clave le rouvre avec le
  // mot de passe reçu : l’étape suivante s’affiche sans nouvelle saisie.
  async function enableWelcomeBiometry(typed) {
    const secrets = typed || creationSecrets.current
    let session = sessionGeneration.current
    if (!secrets || welcomeBiometry.busy) return
    setWelcomeBiometry({ busy: true, error: '' })
    try {
      await tauri.invoke('activer_biometrie', secrets)
    } catch (cause) {
      if (!isCurrentSession(session)) return
      const auth = await tauri.invoke('auth_status').catch(() => null)
      if (!isCurrentSession(session)) return
      // Fermé malgré l’erreur : seule une nouvelle ouverture donne un état sûr.
      if (!auth?.unlocked) return finishRotation(session, true, 'Activation à vérifier. Déverrouillez le coffre pour continuer.')
      setWelcomeBiometry({ busy: false, error: errorMessage(cause, 'Activation impossible. Réessayez ou continuez avec le mot de passe maître.') })
      return
    }
    if (!isCurrentSession(session)) return
    session = ++sessionGeneration.current
    // Relance les minuteries et les écoutes de session, sans quitter l’écran.
    setPhase('reopening')
    try {
      const status = await tauri.invoke('biometrie_status').catch(() => biometry)
      if (!isCurrentSession(session)) return
      setBiometry(status)
      if (!await openVault(session, await tauri.invoke('unlock', { password: secrets.password }))) return
      leaveBiometry()
    } catch (_) {
      if (!isCurrentSession(session)) return
      await lockVault()
      showToast('Déverrouillage rapide activé. Rouvrez le coffre pour continuer.')
    }
  }

  function skipWelcome() {
    forgetCreationSecrets()
    welcome.leave()
  }

  async function resumeWelcome() {
    const session = sessionGeneration.current
    const [current, status] = await Promise.all([
      readChoices(), tauri.invoke('biometrie_status').catch(() => biometry),
    ])
    if (!isCurrentSession(session)) return
    setBiometry(status)
    welcome.resume(Boolean(status?.isAvailable && !status.isEnabled), current)
    setScreen('vault')
  }

  async function completeWelcome(choice) {
    welcome.complete(choice)
    // La connexion au compte se fait coffre fermé. Le rouvrir avec le mot de passe
    // maître fournit la clé dont la synchronisation a besoin.
    if (choice === 'cloud') {
      await lockVault()
      await account.open()
    }
  }

  async function recoverWithKey(recoveryKey, newPassword) {
    const session = sessionGeneration.current
    setBusy(true)
    setError('')
    let published = false
    try {
      const result = await tauri.invoke('recuperer_coffre', { cleRecuperation: recoveryKey, nouveauPassword: newPassword })
      published = true
      if (!isCurrentSession(session)) return
      recordKitStatus(result)
      if (!await openVault(session, result)) return
      setBiometry(emptyBiometry)
      showToast(result.storage_warning || 'Coffre récupéré. Le nouveau mot de passe maître est actif.')
    } catch (cause) {
      await closeNativeSession(session)
      if (!isCurrentSession(session)) return
      setError(published ? 'Le mot de passe a changé. Revenez à l’écran de connexion et utilisez le nouveau mot de passe.' : errorMessage(cause, 'Récupération interrompue. Vérifiez le nouveau mot de passe avant de recommencer.'))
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
      setError(unlockErrorMessage(cause, 'Authentification non confirmée.'))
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
    const current = vault.categories[category]?.[index]
    const payload = {
      categorie: category,
      plateforme: form.plateforme.trim(),
      email: form.email.trim(),
      mdp: form.mdp,
      site: normalizeSiteUrl(form.site) || form.site.trim(),
      notes: form.notes,
      totpSecret: form.totp_secret?.trim() ?? null,
      iconUrl: form.icon_url || '',
      tags: form.tags?.length > MAX_TAGS ? form.tags : normalizeTags(form.tags || []),
    }

    try {
      if (index == null) {
        await tauri.invoke('ajouter', payload)
      } else {
        // Après une actualisation, seule la même fiche à la même position
        // peut faire vérifier ses deux versions par le magasin.
        const original = drawer.entry
        const refreshed = original.identity && original.identity === current?.identity
          && original.reference !== current.reference
        // Le navigateur enregistre notamment la barre finale de l’origine.
        // Une normalisation du formulaire ne constitue pas un changement de site.
        if (refreshed && form.site === original.site) payload.site = original.site
        await tauri.invoke('modifier', {
          ...payload, index,
          reference: refreshed ? current.reference : original.reference,
          ...(refreshed && { referenceOrigine: original.reference }),
        })
      }
      if (!isCurrentSession(session)) return
      setDrawer(null)
      const next = await tauri.invoke('charger')
      if (!isCurrentSession(session)) return
      dispatch(loadSnapshot(next))
      if (index == null) dispatch({ type: 'select-entry', entry: { category, index: next.categories[category].length - 1 } })
      showToast(index == null ? 'Accès ajouté.' : 'Accès modifié.')
    } catch (cause) {
      if (!isCurrentSession(session)) return
      showToast(errorMessage(cause))
    }
  }

  function generatePassword(options) {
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
      const result = await tauri.invoke('supprimer_acces', targetOf(target))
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
      const result = await tauri.invoke('definir_favori', { ...targetOf(target), favorite })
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
        dispatch(loadSnapshot(next))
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
      if (drawer?.category === category) setDrawer(null)
      if (shareTarget?.category === category) setShareTarget(null)
      if (vault.activeCategory === category && vault.view === 'access') {
        dispatch({ type: 'set-query', query: '' })
        dispatch({ type: 'set-filter', filter: 'all' })
      }
      dispatch({ type: 'load', categories: result && typeof result === 'object' ? result : fallback })
      setCategoryDialog(null)
      showToast('Catégorie placée dans la corbeille.')
      if (vault.view === 'trash' || vault.view === 'history') await loadActivity(vault.view)
    } catch (cause) {
      showToast(errorMessage(cause))
    }
  }

  async function lockVault() {
    invalidateSecrets()
    forgetCreationSecrets()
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
    setBackupDialog(null)
    setImportPreview(null)
    setRecoveryKit(null)
    setAutofill((current) => ({ ...current, tokenPreview: '' }))
    setCommandOpen(false)
    setProfileTab(null)
    stopHotkeyCapture.current?.()
    activityRequestGeneration.current.history += 1
    activityRequestGeneration.current.trash += 1
    setActivityItems({ history: [], trash: [] })
    setToast('')
    setError('')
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

  function chooseTheme(value) {
    updatePreference('autoTheme', value === 'auto')
    if (value !== 'auto') updatePreference('darkMode', value === 'dark')
  }

  async function openSettings(section = 'security') {
    const session = sessionGeneration.current
    setProfileTab(null)
    setSettingsSection(section)
    setDrawer(null)
    setShareTarget(null)
    skipWelcome()
    setScreen('settings')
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
      recordKitStatus(auth)
    } catch (_) {
      // Statut indicatif uniquement.
    }
  }

  async function finishRotation(session, removed, message) {
    if (!isCurrentSession(session)) return
    const closing = lockVault()
    const locked = sessionGeneration.current
    setBiometry(emptyBiometry)
    await closing
    const [status, auth] = await Promise.all([
      tauri.invoke('biometrie_status').catch(() => emptyBiometry),
      tauri.invoke('auth_status').catch(() => null),
    ])
    if (!isCurrentSession(locked)) return
    if (auth) recordKitStatus(auth)
    else setKitStatus({ warning: 'Statut du kit indisponible. Gardez les deux kits jusqu’à vérification après redémarrage.' })
    if (!auth || auth.storage_warning) message = 'Résultat à vérifier. Conservez vos kits et contrôlez le coffre après redémarrage.'
    setBiometry(status)
    showToast(removed === false ? message + ' L’ancien accès est révoqué, mais le nettoyage du trousseau reste à vérifier.' : message)
  }

  useEffect(() => {
    if (recoveryKit?.mode !== 'pending') return
    const timeout = window.setTimeout(() => {
      cancelKit()
      showToast('Délai de vérification du kit écoulé.')
    }, 300000)
    return () => window.clearTimeout(timeout)
  }, [recoveryKit])

  function cancelKit() {
    kitRequest.current += 1
    if (recoveryKit?.mode === 'pending') tauri.invoke('annuler_cle_recuperation').catch(() => {})
    setRecoveryKit(null)
  }

  async function handleSettingsAction(type, payload) {
    const session = sessionGeneration.current
    try {
      switch (type) {
        case 'lock': await lockVault(); break
        case 'feedback': showToast(payload); break
        case 'enable-biometry':
        case 'disable-biometry': {
          const enable = type === 'enable-biometry'
          const removed = await tauri.invoke(enable ? 'activer_biometrie' : 'desactiver_biometrie', payload)
          await finishRotation(session, removed, enable ? 'Déverrouillage rapide activé.' : 'Déverrouillage rapide désactivé.')
          break
        }
        case 'change-password': {
          const removed = await tauri.invoke('changer_mot_de_passe_maitre', {
            ancienPassword: payload.old, nouveauPassword: payload.next, cleRecuperation: payload.cleRecuperation,
          })
          await finishRotation(session, removed, 'Mot de passe maître modifié. Le coffre est verrouillé.')
          break
        }
        case 'confirm-recovery-kit': {
          const removed = await tauri.invoke('confirmer_cle_recuperation', { id: recoveryKit.id })
          if (!isCurrentSession(session)) return
          setRecoveryAvailable(true)
          await finishRotation(session, removed, 'Kit activé. L’ancienne clé ne fonctionne plus.')
          break
        }
        case 'open-release-notes':
        case 'open-website': {
          try {
            await tauri.openUrl(type === 'open-release-notes'
              ? `https://github.com/Sch0606/app-mdp/releases/tag/v${encodeURIComponent(updates.release.version)}`
              : SITE_URL)
          } catch (cause) {
            showToast(errorMessage(cause, 'Le site n’a pas pu être ouvert.'))
          }
          break
        }
        case 'record-hotkey': {
          stopHotkeyCapture.current?.()
          showToast('Appuyez sur les touches à utiliser pour verrouiller (Échap pour annuler).')
          // Phase de capture : le raccourci actuel ne verrouille pas pendant la saisie.
          const capture = (event) => {
            event.preventDefault()
            event.stopImmediatePropagation()
            // Les touches de modification seules ne terminent pas la capture.
            if (isModifierOnly(event)) return
            stop()
            const value = hotkeyFromEvent(event)
            if (event.key === 'Escape' && value === 'Escape') {
              showToast('Choix du raccourci annulé.')
              return
            }
            if (!isValidLockHotkey(value)) {
              showToast('Ajoutez Ctrl, Alt ou ⌘ à la touche (ou choisissez une touche F1 à F24).')
              return
            }
            if (isReservedHotkey(value)) {
              showToast(`${displayHotkey(value)} est réservé par macOS. Choisissez une autre combinaison.`)
              return
            }
            updatePreference('lockHotkey', value)
          }
          const stop = () => {
            window.removeEventListener('keydown', capture, true)
            if (stopHotkeyCapture.current === stop) stopHotkeyCapture.current = null
          }
          stopHotkeyCapture.current = stop
          window.addEventListener('keydown', capture, true)
          break
        }
        case 'resume-setup': await resumeWelcome(); break
        case 'prepare-extension': return await tauri.invoke('preparer_extension')
        case 'copy-text': await copySecure(payload.value, payload.message); break
        case 'export': setBackupDialog({ mode: 'export' }); break
        case 'import':
        case 'browser-import': await chooseImport(type === 'import'); break
        case 'set-autofill-enabled': {
          const status = await tauri.invoke('set_autofill_enabled', { enabled: payload })
          if (!isCurrentSession(session)) return
          setAutofill(status)
          showToast(payload ? 'Remplissage automatique activé.' : 'Remplissage automatique désactivé.')
          break
        }
        case 'refresh-desktop-permission': {
          const request = ++permissionRequest.current
          const status = await tauri.invoke('autofill_status').catch(cause => {
            if (!payload?.silent) throw cause
          })
          if (!status || !isCurrentSession(session) || request !== permissionRequest.current) return
          setAutofill(current => current.desktopEnabled && current.desktopNeedsPermission !== status.desktopNeedsPermission
            ? { ...current, desktopNeedsPermission: status.desktopNeedsPermission }
            : current)
          if (!payload?.silent) showToast(status.desktopNeedsPermission ? 'Autorisation toujours requise.' : 'Autorisation accordée.')
          break
        }
        case 'set-desktop-autofill-enabled': {
          permissionRequest.current += 1
          const status = await tauri.invoke('set_desktop_autofill_enabled', { enabled: payload })
          if (!isCurrentSession(session)) return
          setAutofill(status)
          if (payload && status.desktopNeedsPermission) break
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
          const request = ++kitRequest.current
          const id = await tauri.invoke('creer_cle_recuperation', { password: payload })
          if (!isCurrentSession(session) || request !== kitRequest.current) return
          setRecoveryKit({ id, mode: 'pending' })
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
      if (!isCurrentSession(session)) return
      const message = errorMessage(cause)
      if (type === 'confirm-recovery-kit') {
        const auth = await tauri.invoke('auth_status').catch(() => null)
        if (!isCurrentSession(session)) return
        if (!auth || !auth.unlocked || auth.kit_id === recoveryKit?.id) {
          await finishRotation(session, true, 'Vérifiez le numéro actif avant de retirer un kit.')
          return
        }
        recordKitStatus(auth)
        showToast(message + ' Aucun nouveau kit activé. Conservez le kit actuel.')
        return
      }
      showToast(message)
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
        const data = await tauri.invoke('importer', { password, lot: backupDialog.lot })
        if (!isCurrentSession(session)) return
        dispatch(loadSnapshot(data))
        setScreen('vault')
        showToast(data.durable ? 'Sauvegarde fusionnée. Les clés actuelles sont conservées.' : 'Fusion publiée. Synchronisation incertaine, conservez la sauvegarde et vérifiez le coffre après redémarrage.')
      }
      setBackupDialog(null)
    } catch (cause) {
      if (isCurrentSession(session)) showToast(errorMessage(cause))
    }
  }

  function cancelImport(lot) {
    if (lot) tauri.invoke('annuler_import', { lot }).catch(() => {})
  }

  async function chooseImport(sauvegarde) {
    const request = ++importRequest.current
    const session = sessionGeneration.current
    try {
      const preview = await tauri.invoke('previsualiser_import', { sauvegarde })
      if (!preview) return
      if (request !== importRequest.current || !isCurrentSession(session)) return cancelImport(preview.lot)
      if (sauvegarde) setBackupDialog({ mode: 'import', lot: preview.lot })
      else if (preview.entries.length) setImportPreview(preview)
      else showToast(`Aucun mot de passe détecté dans ce fichier.${preview.ignored ? ' Éléments écartés : ' + preview.ignored : ''}`)
    } catch (cause) {
      if (request === importRequest.current && isCurrentSession(session)) showToast(errorMessage(cause, 'Import impossible. Vérifiez le fichier.'))
    }
  }

  async function confirmBrowserImport(entries) {
    const session = sessionGeneration.current
    try {
      const data = await tauri.invoke('importer_selection', { entries: entries.map(({ lot, index }) => ({ lot, index })) })
      if (!isCurrentSession(session)) return
      dispatch({ type: 'load', categories: data })
      setImportPreview(null)
      setScreen('vault')
      showToast(`${entries.length} accès importé${entries.length > 1 ? 's' : ''}.`)
    } catch (cause) {
      if (isCurrentSession(session)) showToast(errorMessage(cause))
    }
  }

  async function loadActivity(view, background = false) {
    const session = sessionGeneration.current
    const request = ++activityRequestGeneration.current[view]
    const current = () => isCurrentSession(session) && request === activityRequestGeneration.current[view]
    try {
      const items = await tauri.invoke(view === 'history' ? 'charger_historique' : 'charger_corbeille')
      if (current()) setActivityItems(previous => ({ ...previous, [view]: items }))
    } catch (cause) {
      if (current()) {
        setActivityItems(previous => ({ ...previous, [view]: [] }))
        if (background) throw cause
        showToast(errorMessage(cause))
      }
    }
  }

  async function handleVaultAction(type, payload) {
    switch (type) {
      case 'select-category':
        setDrawer(null)
        setShareTarget(null)
        dispatch({ type, category: payload })
        break
      case 'query': dispatch({ type: 'set-query', query: payload }); break
      case 'filter':
        if (vault.view === 'tags' && !drawer) dispatch({ type: 'select-entry', entry: null })
        dispatch({ type: 'set-filter', filter: payload })
        break
      case 'create-tag':
      case 'change-tag': {
        const session = sessionGeneration.current
        try {
          const creating = type === 'create-tag'
          const data = await tauri.invoke(creating ? 'creer_etiquette' : 'modifier_etiquette', payload)
          if (!isCurrentSession(session)) return false
          const load = loadSnapshot(data)
          if (creating) {
            dispatch({ type: 'tag-created', name: payload.nom })
            showToast('Étiquette créée.')
          } else {
            dispatch({ type: 'replace-tag-filter', previous: payload.etiquette, next: payload.nouveauNom })
            showToast(payload.nouveauNom ? 'Étiquette mise à jour.' : 'Étiquette supprimée.')
          }
          dispatch(load)
          return true
        } catch (cause) {
          if (isCurrentSession(session)) showToast(errorMessage(cause))
          return false
        }
      }
      case 'view': {
        setDrawer(null)
        setShareTarget(null)
        dispatch({ type: 'set-view', view: payload })
        if (payload === 'history' || payload === 'trash') {
          setActivityItems(previous => ({ ...previous, [payload]: null }))
          await loadActivity(payload)
        }
        break
      }
      case 'new-entry': {
        const generate = Boolean(payload?.generate)
        const initialTag = vault.view === 'tags' && vault.filter.startsWith('tag:') ? vault.filter.slice(4) : null
        dispatch({ type: 'set-view', view: 'access' })
        dispatch({ type: 'select-entry', entry: null })
        setShareTarget(null)
        setDrawer({ category: vault.activeCategory, index: null, entry: null, generate, initialTag })
        break
      }
      case 'show-tag':
        setDrawer(null)
        setShareTarget(null)
        dispatch({ type: 'set-view', view: 'tags' })
        dispatch({ type: 'set-filter', filter: `tag:${payload}` })
        break
      case 'edit-entry':
        if (vault.view !== 'favorites' && vault.view !== 'tags') {
          if (payload.category !== vault.activeCategory) dispatch({ type: 'select-category', category: payload.category })
          dispatch({ type: 'set-view', view: 'access' })
        }
        dispatch({ type: 'select-entry', entry: payload })
        setShareTarget(null)
        setDrawer({ category: payload.category, index: payload.index, entry: payload })
        break
      case 'select-entry':
        setDrawer(null)
        setShareTarget(null)
        dispatch({ type: 'select-entry', entry: payload })
        if (payload) markAccessed(payload)
        break
      case 'share-entry': setDrawer(null); setShareTarget(payload); break
      case 'delete-entry': await deleteEntry(payload); break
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
        try {
          const result = await tauri.invoke('restaurer_historique', { index: payload })
          if (!isCurrentSession(session)) break
          dispatch({ type: 'load', categories: result })
          const items = await tauri.invoke('charger_historique')
          if (!isCurrentSession(session)) break
          setActivityItems((current) => ({ ...current, history: items }))
          showToast('Version restaurée.')
        } catch (cause) {
          if (isCurrentSession(session)) showToast(errorMessage(cause, 'L’opération n’a pas pu être terminée.'))
        }
        break
      }
      case 'restore-trash': {
        const session = sessionGeneration.current
        try {
          const result = await tauri.invoke('restaurer_corbeille', payload)
          if (!isCurrentSession(session)) break
          dispatch({ type: 'load', categories: result })
          showToast(payload.groupe ? 'Catégorie restaurée.' : 'Accès restauré.')
          await loadActivity('trash')
        } catch (cause) {
          if (isCurrentSession(session)) showToast(errorMessage(cause, 'L’opération n’a pas pu être terminée.'))
        }
        break
      }
      case 'merge-duplicates': {
        const session = sessionGeneration.current
        try {
          const result = await tauri.invoke('fusionner_doublons', {
            categorieGardee: payload.keep.category,
            indexGarde: payload.keep.index,
            referenceGardee: payload.keep.reference,
            categorieRetiree: payload.drop.category,
            indexRetire: payload.drop.index,
            referenceRetiree: payload.drop.reference,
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
        try {
          await tauri.invoke('supprimer_corbeille', payload)
          if (!isCurrentSession(session)) break
          activityRequestGeneration.current.history += 1
          setActivityItems({ history: [], trash: [] })
          showToast(payload.groupe ? 'Catégorie supprimée définitivement.' : 'Accès supprimé définitivement.')
          await loadActivity('trash')
        } catch (cause) {
          if (isCurrentSession(session)) showToast(errorMessage(cause, 'L’opération n’a pas pu être terminée.'))
        }
        break
      }
      case 'empty-trash': {
        const session = sessionGeneration.current
        try {
          await tauri.invoke('vider_corbeille')
          if (!isCurrentSession(session)) break
          activityRequestGeneration.current.trash += 1
          activityRequestGeneration.current.history += 1
          setActivityItems({ history: [], trash: [] })
          showToast('Corbeille vidée.')
        } catch (cause) {
          if (isCurrentSession(session)) showToast(errorMessage(cause, 'L’opération n’a pas pu être terminée.'))
        }
        break
      }
      case 'add-category': setCategoryDialog({ type: 'create', value: '' }); break
      case 'open-profile': setProfileTab('profile'); break
      case 'open-settings': await openSettings(payload); break
      case 'lock': await lockVault(); break
      default: break
    }
  }

  // Date la consultation côté coffre, puis localement pour le filtre « Récents ».
  function markAccessed(entry) {
    const session = sessionGeneration.current
    tauri.invoke('marquer_consulte', targetOf(entry))
      .then(() => {
        if (isCurrentSession(session)) dispatch({ type: 'mark-accessed', category: entry.category, index: entry.index, reference: entry.reference, at: Math.floor(Date.now() / 1000) })
      })
      .catch(() => {})
  }

  async function handleCommandAction(action, entry) {
    if (!entry) return
    if (action === 'edit') {
      // La palette s’ouvre aussi depuis les paramètres : revenir au coffre.
      setScreen('vault')
      dispatch({ type: 'select-category', category: entry.category })
      dispatch({ type: 'select-entry', entry })
      setShareTarget(null)
      setDrawer({ category: entry.category, index: entry.index, entry })
      setCommandOpen(false)
      markAccessed(entry)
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
        setCommandOpen(false)
        await tauri.openUrl(site).catch(() => window.open(site, '_blank', 'noopener,noreferrer'))
        markAccessed(entry)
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
  const selectedEntry = vault.selected ? vault.categories[vault.selected.category]?.[vault.selected.index] : null
  const detailPane = drawer
    ? <EntryDrawer indicator={report?.indicators?.[drawer.entry?.reference]} key={`edit-${drawer.category}-${drawer.index ?? 'new'}`} open generateOnOpen={drawer.generate} entry={drawer.entry} initialTag={drawer.initialTag} knownTags={vault.tags} onClose={() => setDrawer(null)} onSave={saveEntry} onGenerate={generatePassword} />
    : selectedEntry
      ? <EntryDetail strength={report?.indicators?.[selectedEntry.reference]} key={selectedEntry.reference} entry={{ ...selectedEntry, category: vault.selected.category, index: vault.selected.index }} onAction={stableVaultAction} />
      : null
  const menuTarget = entryMenu?.target
  const commandEntries = useMemo(() => allEntries(vault.categories), [vault.categories])
  const opened = phase === 'unlocked' || phase === 'reopening'
  // Dans le cadre du parcours aussi quand il est passé : le coffre n’apparaît qu’ensuite.
  const showKit = opened && recoveryKit?.mode === 'setup'
  const showPassword = phase === 'locked' && !configured && welcome.stage === 'steps'
  const canOfferBiometry = Boolean(biometry.isAvailable && !biometry.isEnabled)
  const showIntro = phase === 'locked' && !configured && welcome.stage === 'intro'
  const showSteps = opened && welcome.stage === 'steps' && !recoveryKit
  const showRecap = opened && welcome.stage === 'recap' && !recoveryKit
  const inWelcome = showKit || showSteps || showRecap
  const canShowUpdate = phase === 'unlocked' && screen === 'vault' && !inWelcome && !drawer && !commandOpen && !profileTab
    && !recoveryKit && !categoryDialog && !backupDialog && !shareTarget && !importPreview && !cloudSync.link

  return (
    <div className="clave-app" data-testid="clave-app" data-theme={darkMode ? 'dark' : 'light'}>
      <AnimatePresence key={phase === 'locked' ? 'locked' : 'active'} mode="wait">
        {phase === 'loading' && <LaunchScreen key="launch" />}
        {showIntro && (
          <Suspense key="welcome" fallback={null}>
            <WelcomeIntro onStart={welcome.start} onSkip={welcome.leave} />
          </Suspense>
        )}
        {showPassword && (
          <Suspense key="welcome-password" fallback={null}>
            <WelcomePassword total={totalSteps(canOfferBiometry)} busy={busy} error={error} onPassword={authenticateWithPassword} onSkip={welcome.leave} />
          </Suspense>
        )}
        {phase === 'locked' && !showIntro && !showPassword && (
          <LockScreen
            key="lock"
            account={account}
            configured={configured}
            kitStatus={kitStatus}
            recoveryAvailable={recoveryAvailable}
            biometry={welcome.cloud ? emptyBiometry : biometry}
            biometricState={biometricState}
            busy={busy}
            error={error}
            onPassword={authenticateWithPassword}
            onBiometry={authenticateWithBiometry}
            onRecover={recoverWithKey}
          />
        )}
        {opened && (
          <motion.div key="workspace" {...motionProps(reduced)}>
            {/* Hors d’AnimatePresence : ces écrans remplacent le coffre sans attendre sa sortie. */}
            {showKit ? (
              <Suspense fallback={null}>
                <WelcomeKit recoveryKey={recoveryKit.key} total={welcome.stage === 'steps' ? totalSteps(welcome.offersBiometry) : null} onCopy={(key) => copySecure(key, 'Clé de récupération copiée.')} onFeedback={showToast} onContinue={cancelKit} />
              </Suspense>
            ) : showSteps ? (
              <Suspense fallback={null}>
                <WelcomeSteps
                  offset={welcome.baseline ? 0 : 2}
                  needsSecrets={!hasCreationSecrets}
                  needsKit={Boolean(biometry.needsKit)}
                  step={welcome.step}
                  offersBiometry={welcome.offersBiometry}
                  biometry={biometry}
                  biometryState={welcomeBiometry}
                  choices={welcome.choices}
                  theme={preferences.autoTheme ? 'auto' : darkMode ? 'dark' : 'light'}
                  onStep={welcome.setStep}
                  onBiometry={enableWelcomeBiometry}
                  onDeclineBiometry={leaveBiometry}
                  onAction={handleSettingsAction}
                  onChoose={welcome.choose}
                  onTheme={chooseTheme}
                  onSkip={skipWelcome}
                  onComplete={completeWelcome}
                />
              </Suspense>
            ) : showRecap ? (
              <Suspense fallback={null}>
                <WelcomeRecap biometryLabel={biometry.isEnabled ? biometryMethodTitle(biometry.biometryType) : ''} choices={welcome.choices} baseline={welcome.baseline} onApplied={welcome.applied} onOpenSettings={openSettings} onFinish={() => { setCommandOpen(false); welcome.leave() }} />
              </Suspense>
            ) : (
            <AnimatePresence mode="wait" initial={false}>
              {screen === 'vault' ? (
                <motion.div key="vault-screen" {...motionProps(reduced)}>
                  <Suspense fallback={null}>
                    <TagColorsContext.Provider value={vault.tagColors}>
                      <VaultWorkspace account={account} report={report} syncIndicator={cloudSync.indicator} state={vault} activityItems={activityItems[vault.view]} showToolbarLock={preferences.showToolbarLock} detail={detailPane} editing={Boolean(drawer)} onAction={stableVaultAction} />
                    </TagColorsContext.Provider>
                  </Suspense>
                </motion.div>
              ) : (
                <Suspense key="settings-screen" fallback={null}>
                  <SettingsView
                    setupPending={welcome.pending}
                    cloudSync={{ ...cloudSync, account }}
                    initialSection={settingsSection}
                    preferences={preferences}
                    darkMode={darkMode}
                    biometry={biometry}
                    updates={updates}
                    autofill={autofill}
                    systemLock={systemLock}
                    screenProtection={screenProtection}
                    kitStatus={kitStatus}
                    recoveryConfigured={recoveryAvailable}
                    onClose={() => {
                      if (recoveryKit?.mode === 'pending') cancelKit()
                      else kitRequest.current += 1
                      importRequest.current += 1
                      cancelImport(backupDialog?.lot)
                      cancelImport(importPreview?.lot)
                      setImportPreview(null)
                      setBackupDialog(null)
                      setScreen('vault')
                    }}
                    onPreference={updatePreference}
                    onAction={handleSettingsAction}
                  />
                </Suspense>
              )}
            </AnimatePresence>
            )}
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
        onDelete={() => deleteEntry(menuTarget)}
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
        <label className="dialog-field"><span>Nouveau nom</span><input id="rename-input" maxLength={60} value={categoryDialog?.value || ''} onChange={(event) => setCategoryDialog((current) => ({ ...current, value: event.target.value }))} onKeyDown={(event) => { if (event.key === 'Enter') renameCategory() }} autoFocus /></label>
      </Dialog>
      <Dialog
        open={categoryDialog?.type === 'delete'}
        title="Supprimer cette catégorie ?"
        labelledBy="delete-title"
        description={`La catégorie « ${categoryDialog?.category || ''} » et tous ses accès seront récupérables dans la corbeille pendant 30 jours.`}
        onClose={() => setCategoryDialog(null)}
        actions={<><button className="secondary-button" id="cancel-delete" type="button" onClick={() => setCategoryDialog(null)}>Annuler</button><button className="danger-button" id="confirm-delete" type="button" onClick={deleteCategory}>Supprimer</button></>}
      />
      <ExtensionCheckDialog
        key={extensionCheck?.id}
        request={extensionCheck}
        onConfirm={async (password) => {
          await tauri.invoke('verifier_extension', { id: extensionCheck.id, password })
          setExtensionCheck(null)
          showToast('Identité confirmée. Retournez dans le navigateur.')
        }}
        onClose={() => {
          tauri.invoke('annuler_verification_extension', { id: extensionCheck.id }).catch(() => {})
          setExtensionCheck(null)
        }}
      />
      <BackupDialog state={backupDialog} onClose={() => { cancelImport(backupDialog?.lot); setBackupDialog(null) }} onConfirm={confirmBackup} />
      <ImportPreviewDialog key={importPreview?.lot} entries={importPreview?.entries} ignored={importPreview?.ignored} onClose={() => {
        cancelImport(importPreview?.lot)
        setImportPreview(null)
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
      {phase === 'unlocked' && cloudSync.link && !recoveryKit && !categoryDialog && !backupDialog && !shareTarget && !importPreview && <CloudPairing {...cloudSync} />}
      <RecoveryKitDialog kit={recoveryKit?.mode === 'pending' ? recoveryKit : null} onClose={cancelKit} onActivate={() => handleSettingsAction('confirm-recovery-kit')} />
      </Suspense>
      <Suspense fallback={null}>
        {phase === 'unlocked' && screen === 'vault' && !inWelcome && (
          <ProfileView tab={profileTab} onTab={setProfileTab} account={account} cloudSync={cloudSync} onLock={lockVault} />
        )}
      </Suspense>
      <Suspense fallback={null}>
      <CommandPalette
        open={commandOpen && !inWelcome}
        entries={commandEntries}
        onClose={() => setCommandOpen(false)}
        onAction={handleCommandAction}
      />
      </Suspense>
      {canShowUpdate && notice.showNotice && (
        <UpdateNotice updates={notice} onOpenNotes={() => handleSettingsAction('open-release-notes')} />
      )}
      <Toast message={toast} onDismiss={() => setToast('')} />
    </div>
  )
}
