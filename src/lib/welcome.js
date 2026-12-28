// Choix du premier lancement, appliqués ensemble à la fin du parcours, coffre ouvert.
import { errorMessage, tauri } from './tauri.js'

// Le remplissage donne accès aux identifiants : il reste à cocher par l’utilisateur.
// Les protections, déjà actives par défaut dans Clave, sont cochées d’avance.
export const defaultChoices = { desktop: false, extension: false, systemLock: true, screenProtection: true }

const settings = [
  { id: 'desktop', command: 'set_desktop_autofill_enabled', args: enabled => ({ enabled }),
    outcome: status => status?.desktopNeedsPermission ? 'permission' : 'done' },
  { id: 'extension', command: 'set_autofill_enabled', args: enabled => ({ enabled }), outcome: status => status?.extensionConnected ? 'done' : 'install' },
  { id: 'systemLock', command: 'definir_verrouillage_systeme', args: enabled => ({ onSessionLock: enabled, onSleep: enabled }),
    outcome: status => status?.supported === false ? 'unsupported' : 'done' },
  { id: 'screenProtection', command: 'definir_protection_ecran', args: enabled => ({ enabled }),
    outcome: status => status?.supported === false ? 'unsupported' : 'done' },
]

// Un réglage refusé n’empêche pas les suivants. `onResult` reçoit aussi l’échec d’un
// réglage décoché, pour ne jamais laisser croire qu’il a été désactivé.
export async function applyChoices(choices, onResult, { baseline = null, invoke = tauri.invoke } = {}) {
  for (const { id, command, args, outcome } of settings) {
    const enabled = choices[id]
    // Reprise : ne pas toucher à un réglage resté désactivé, même partiellement.
    if (!enabled && baseline?.[id] === false) continue
    try {
      const status = await invoke(command, args(enabled))
      if (enabled) onResult(id, { state: outcome(status) })
    } catch (cause) {
      onResult(id, { state: 'error', message: errorMessage(cause, 'Ce réglage n’a pas pu être appliqué.') })
    }
  }
}

// Une reprise part des réglages actuels, pas des valeurs conseillées au premier lancement.
export async function readChoices(invoke = tauri.invoke) {
  const read = command => invoke(command).catch(() => null)
  const [autofill, lock, screen] = await Promise.all([
    read('autofill_status'), read('verrouillage_systeme_status'), read('protection_ecran_status'),
  ])
  return {
    desktop: Boolean(autofill?.desktopEnabled),
    extension: Boolean(autofill?.enabled),
    systemLock: Boolean(lock?.onSessionLock && lock?.onSleep),
    screenProtection: Boolean(screen?.enabled),
  }
}

// Étapes comptées dans la progression : mot de passe et kit, biométrie éventuelle, puis
// remplissage, protections, affichage et compte.
export const totalSteps = biometry => biometry ? 7 : 6
