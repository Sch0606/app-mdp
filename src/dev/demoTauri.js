import { demoVault } from './demoVault.js'
// Pont Tauri simulé pour travailler l'interface dans un navigateur (`pnpm web:dev`, puis
// ouvrir /?demo ou /?demo=locked). Jamais inclus dans un build de production : main.jsx ne
// l'importe que sous `import.meta.env.DEV`.

export function installDemoTauri({ locked = false } = {}) {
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
      { plateforme: 'Figma', email: 'design@entreprise.fr', mdp: 'Fg-2026!secure', site: 'https://figma.com', notes: '', totp_secret: '', tags: [], favorite: false, updated_at: now - 60 * day },
    ],
  }
  let biometric = true
  let auth = { configured: true, unlocked: !locked, recovery_configured: true }
  let autofill = { enabled: true, running: true, port: 32191, token: 'demo-pairing-token-1234', desktopEnabled: false, desktopSupported: true, desktopNeedsPermission: false, desktopPlatform: 'windows' }
  const listeners = new Map()

  const invoke = async (command, args = {}) => {
    switch (command) {
      case 'signaler_activite': return undefined
      case 'auth_status': return structuredClone(auth)
      case 'creer_cle_recuperation': return 'A1234567890123456789'
      case 'annuler_cle_recuperation': return
      case 'confirmer_cle_recuperation':
        auth = { ...auth, kit_id: 'A1234567890123456789', recovery_configured: true, unlocked: false }
        biometric = false
        return true
      case 'changer_mot_de_passe_maitre':
      case 'activer_biometrie':
      case 'desactiver_biometrie':
        biometric = command === 'activer_biometrie'
        auth.unlocked = false
        return true
      case 'biometrie_status': return { isAvailable: true, isEnabled: biometric, biometryType: 'WindowsHello', error: null }
      case 'charger': return structuredClone(vault)
      case 'unlock':
      case 'deverrouiller_biometrie':
        await new Promise((resolve) => setTimeout(resolve, 1800))
        auth = { ...auth, unlocked: true }
        return structuredClone(auth)
      case 'lock': auth = { ...auth, unlocked: false }; return structuredClone(auth)
      case 'verrouillage_systeme_status': return { supported: true, onSessionLock: true, onSleep: true }
      case 'protection_ecran_status': return { supported: true, enabled: true }
      case 'autofill_status': return structuredClone(autofill)
      case 'set_autofill_enabled': autofill = { ...autofill, enabled: args.enabled }; return structuredClone(autofill)
      case 'set_desktop_autofill_enabled': autofill = { ...autofill, desktopEnabled: args.enabled }; return structuredClone(autofill)
      case 'verifier_fuites': return { compromised: [{ categorie: 'Perso', index: 1, count: 9_659_365 }], checked: 6, requests: 6 }
      case 'generer_totp': {
        const step = Math.floor(Date.now() / 30_000)
        return { code: String((step * 7919) % 1_000_000).padStart(6, '0'), remaining: 30 - Math.floor(Date.now() / 1000) % 30 }
      }
      case 'charger_historique':
      case 'charger_corbeille': return []
      case 'ajouter':
        ;(vault[args.categorie] ||= []).push({ plateforme: args.plateforme, email: args.email, mdp: args.mdp, site: args.site, notes: args.notes, totp_secret: args.totpSecret, tags: args.tags, updated_at: Math.floor(Date.now() / 1000) })
        return undefined
      default: return undefined
    }
  }

  window.__TAURI__ = {
    core: { invoke: demoVault(invoke) },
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
