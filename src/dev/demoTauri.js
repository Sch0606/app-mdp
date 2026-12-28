import { demoVault } from './demoVault.js'
// Pont Tauri simulé pour travailler l'interface dans un navigateur (`pnpm web:dev`, puis
// ouvrir /?demo, /?demo=locked ou /?demo=nouveau pour le premier lancement). Jamais inclus dans un build de production : main.jsx ne
// l'importe que sous `import.meta.env.DEV`.

export function installDemoTauri({ fresh = false, locked = false, sync = false, linked = false } = {}) {
  // Le coffre stocke ses dates en secondes.
  const now = Math.floor(Date.now() / 1000)
  const day = 86_400
  const vault = {
    Perso: [
      { plateforme: 'GitHub', email: 'dev@example.fr', mdp: 'Long-secret-42!Unique', site: 'https://github.com', notes: 'Compte principal', totp_secret: 'JBSWY3DPEHPK3PXP', tags: ['dev'], favorite: true, updated_at: now - 2 * day },
      { plateforme: 'Banque', email: 'moi@example.fr', mdp: 'password', site: 'https://banque.fr', notes: '', totp_secret: '', tags: ['finances'], favorite: false, updated_at: now - 400 * day },
      { plateforme: 'Netflix', email: 'moi@example.fr', mdp: 'password', site: 'https://netflix.com', notes: '', totp_secret: '', tags: [], favorite: false, updated_at: now - 30 * day },
      { plateforme: 'Apple', email: 'moi@icloud.com', mdp: 'q7#Vb2!mZr9$LxPw', site: 'https://apple.com', notes: '', totp_secret: '', tags: [], favorite: true, updated_at: now - 5 * day },
    ],
    Travail: [
      { plateforme: 'GitLab', email: 'dev@entreprise.fr', mdp: 'Tres-Long-Unique-2026!', site: 'https://gitlab.com', notes: '', totp_secret: '', tags: ['dev'], favorite: false, updated_at: now - 9 * day },
      { plateforme: 'Figma', email: 'design@entreprise.fr', mdp: 'Fg-2026!secure', site: 'https://figma.com', notes: '', totp_secret: '', tags: [], favorite: true, updated_at: now - 60 * day },
    ],
  }
  for (const entry of Object.values(vault).flat()) entry.identity = crypto.randomUUID()
  const trash = []
  const groups = new Map()
  function ensureCategory(name) {
    if (!Object.hasOwn(vault, name)) {
      Object.defineProperty(vault, name, { value: [], enumerable: true, configurable: true })
    }
    return vault[name]
  }
  let biometric = !fresh
  if (fresh) {
    for (const name of Object.keys(vault)) delete vault[name]
    vault.Perso = []
  }
  let auth = { configured: !fresh, unlocked: !locked && !fresh, recovery_configured: !fresh }
  let autofill = { enabled: true, running: true, port: 32191, token: 'demo-pairing-token-1234', desktopEnabled: false, desktopSupported: true, desktopNeedsPermission: false, desktopPlatform: 'windows' }
  const listeners = new Map()
  const syncEnabled = sync || linked
  const admin = linked
  let paused = false
  let lastSync = 0
  let pending

  function emit(name, payload) {
    listeners.get(name)?.forEach(handler => handler({ payload }))
  }

  function stopSync() {
    if (!pending) return
    clearTimeout(pending)
    pending = undefined
    emit('auto-cloud', false)
  }

  // Délai purement visuel pour rendre l’état « En cours » perceptible dans la démo.
  function simulateSync() {
    if (!linked || paused || !auth.unlocked) return
    clearTimeout(pending)
    emit('auto-cloud', true)
    pending = setTimeout(() => {
      stopSync()
      if (auth.unlocked) emit('rapport-cloud', syncReport('automatique'))
    }, 900)
  }

  // Le vrai panneau pilote cette simulation avec ses propres minuteries.
  function syncReport(operation) {
    if (operation === 'suspendre') {
      stopSync()
      paused = true
    }
    if (operation === 'reactiver') paused = false
    const report = { actif: linked && !paused, admin, disponible: true, derniere: lastSync }
    if (paused) return { ...report, etat: 'suspendu', suspendu: true }
    if (operation === 'connecter' && !linked) {
      return {
        ...report, etat: 'association',
        liaison: {
          phase: 'validation', demande: 'demo',
          appareils: [{ id: 'demo', name: 'Application de démonstration' }],
        },
      }
    }
    if (operation.association === 'annuler') return { ...report, etat: 'annule' }
    if (operation.valider_association) {
      if (operation.valider_association.code !== '000042') throw new Error('Code d’application incorrect ou expiré.')
      linked = true
    }
    lastSync = Math.floor(Date.now() / 1000)
    return { ...report, actif: linked, etat: 'termine', derniere: lastSync }
  }

  const invoke = async (command, args = {}) => {
    switch (command) {
      case 'signaler_activite': return undefined
      case 'auth_status': return structuredClone(auth)
      case 'statut_cloud':
        if (!syncEnabled || !args.synchronisation) return 'non_configure'
        return paused ? 'suspendu' : 'pret'
      case 'gerer_ordinateurs_cloud': return syncEnabled ? { coffre: syncReport(args.operation) } : undefined
      case 'creer_cle_recuperation': return 'A1234567890123456789'
      case 'annuler_cle_recuperation': return
      case 'confirmer_cle_recuperation':
        auth = { ...auth, kit_id: 'A1234567890123456789', recovery_configured: true, unlocked: false }
        biometric = false
        return true
      case 'changer_mot_de_passe_maitre':
      case 'activer_biometrie':
      case 'desactiver_biometrie':
        if (fresh) await new Promise(resolve => setTimeout(resolve, 1200))
        biometric = command === 'activer_biometrie'
        auth.unlocked = false
        return true
      case 'verifier_extension':
      case 'annuler_verification_extension': return
      case 'biometrie_status': return { isAvailable: true, isEnabled: biometric, biometryType: 'WindowsHello', error: null }
      case 'charger': return structuredClone(vault)
      case 'domaines_2fa': return ['github.com']
      case 'setup_master_password':
        auth = { configured: true, unlocked: true, recovery_configured: true }
        return { ...auth, recoveryKey: 'ABCD-EFGH-IJKL-MNOP-QRST-UVWX-YZ23-4567' }
      case 'definir_verrouillage_systeme': return { supported: true, onSessionLock: args.onSessionLock, onSleep: args.onSleep }
      case 'preparer_extension': return 'Clave - Extension navigateur'
      case 'definir_protection_ecran': return { supported: true, enabled: args.enabled }
      case 'unlock':
      case 'deverrouiller_biometrie':
        await new Promise((resolve) => setTimeout(resolve, 1800))
        auth = { ...auth, unlocked: true }
        return structuredClone(auth)
      case 'lock': stopSync(); auth = { ...auth, unlocked: false }; return structuredClone(auth)
      case 'verrouillage_systeme_status': return { supported: true, onSessionLock: true, onSleep: true }
      case 'protection_ecran_status': return { supported: true, enabled: true }
      case 'copier_code_liaison':
        // Simule le code collé dans l’extension quelques secondes plus tard.
        setTimeout(() => { autofill = { ...autofill, extensionConnected: true } }, 4000)
        return
      case 'autofill_status': return structuredClone(autofill)
      case 'set_autofill_enabled': autofill = { ...autofill, enabled: args.enabled }; return structuredClone(autofill)
      case 'set_desktop_autofill_enabled': autofill = { ...autofill, desktopEnabled: args.enabled }; return structuredClone(autofill)
      case 'generer_totp': {
        const step = Math.floor(Date.now() / 30_000)
        return { code: String((step * 7919) % 1_000_000).padStart(6, '0'), remaining: 30 - Math.floor(Date.now() / 1000) % 30 }
      }
      case 'charger_historique': return []
      case 'charger_corbeille': {
        const indexed = trash.map((item, index) => ({ ...item, index }))
        const items = indexed.filter(item => !item.group)
        for (const [groupe, category] of groups) {
          items.push({ ...category, groupe, entries: indexed.filter(item => item.group === groupe) })
        }
        return structuredClone(items.sort((a, b) => a.timestamp - b.timestamp))
      }
      case 'definir_favori':
        vault[args.categorie][args.index].favorite = args.favorite
        return structuredClone(vault)
      case 'modifier_etiquette':
        for (const entry of Object.values(vault).flat()) {
          entry.tags = [...new Set((entry.tags || []).map(tag => tag === args.etiquette ? args.nouveauNom : tag).filter(Boolean))]
        }
        return structuredClone(vault)
      case 'marquer_consulte':
        vault[args.categorie][args.index].last_accessed = Math.floor(Date.now() / 1000)
        return
      case 'supprimer_acces': {
        const [entry] = vault[args.categorie].splice(args.index, 1)
        if (!entry) throw new Error('Accès introuvable.')
        trash.push({ categorie: args.categorie, entry, timestamp: Math.floor(Date.now() / 1000) })
        return structuredClone(vault)
      }
      case 'restaurer_corbeille':
      case 'supprimer_corbeille': {
        const restore = command === 'restaurer_corbeille'
        if (args.groupe) {
          const category = groups.get(args.groupe)
          if (!category) throw new Error('Catégorie introuvable.')
          const items = trash.filter(item => item.group === args.groupe)
          if (restore) ensureCategory(category.categorie).push(...items.map(item => item.entry))
          groups.delete(args.groupe)
          trash.splice(0, trash.length, ...trash.filter(item => item.group !== args.groupe))
        } else {
          const [item] = trash.splice(args.index, 1)
          if (!item) throw new Error('Accès introuvable.')
          if (restore) ensureCategory(item.categorie).push(item.entry)
          if (item.group && !trash.some(other => other.group === item.group)) groups.delete(item.group)
        }
        return restore ? structuredClone(vault) : undefined
      }
      case 'vider_corbeille': trash.length = 0; groups.clear(); return
      case 'ajouter_categorie':
        ensureCategory(args.categorie)
        return
      case 'renommer_categorie':
        ensureCategory(args.nouveauNom).push(...vault[args.ancienNom])
        delete vault[args.ancienNom]
        return
      case 'supprimer_categorie': {
        const group = crypto.randomUUID()
        const category = { categorie: args.categorie, timestamp: Math.floor(Date.now() / 1000) }
        groups.set(group, category)
        for (const entry of vault[args.categorie]) trash.push({ ...category, entry, group })
        delete vault[args.categorie]
        if (!Object.keys(vault).length) ensureCategory('Perso')
        return structuredClone(vault)
      }
      case 'modifier': {
        const entry = vault[args.categorie][args.index]
        Object.assign(entry, { plateforme: args.plateforme, email: args.email, site: args.site, tags: args.tags,
          mdp: args.mdp ?? entry.mdp, notes: args.notes ?? entry.notes, totp_secret: args.totpSecret ?? entry.totp_secret })
        return
      }
      case 'ajouter':
        ;(vault[args.categorie] ||= []).push({ identity: crypto.randomUUID(), plateforme: args.plateforme, email: args.email, mdp: args.mdp, site: args.site, notes: args.notes, totp_secret: args.totpSecret, tags: args.tags, updated_at: Math.floor(Date.now() / 1000) })
        return undefined
      default: return undefined
    }
  }

  const mutations = new Set([
    'ajouter', 'modifier', 'definir_favori', 'supprimer_acces', 'creer_etiquette', 'modifier_etiquette',
    'restaurer_corbeille', 'supprimer_corbeille', 'vider_corbeille',
    'ajouter_categorie', 'renommer_categorie', 'supprimer_categorie',
  ])
  const run = demoVault(invoke)
  window.__TAURI__ = {
    core: {
      async invoke(command, args) {
        const result = await run(command, args)
        if (mutations.has(command)) simulateSync()
        return result
      },
    },
    clipboardManager: { writeText: async () => {}, readText: async () => '', clear: async () => {} },
    updater: { check: async () => null },
    process: { relaunch: async () => {} },
    app: { getVersion: async () => '0.4.0-demo' },
    event: {
      listen: async (name, handler) => {
        listeners.set(name, [...(listeners.get(name) || []), handler])
        return () => listeners.set(name, (listeners.get(name) || []).filter((item) => item !== handler))
      },
    },
  }
}
