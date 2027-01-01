// Le portail ne communique au cadre ni ticket, ni identifiants, ni action.
const protectedCommands = new Set([
  'connecter_cloud', 'creer_compte_cloud', 'demander_recuperation_cloud', 'renvoyer_code_cloud',
  'modifier_mot_de_passe_cloud', 'desactiver_validation_cloud', 'associer_appareil_cloud',
  'retirer_appareil_cloud', 'supprimer_compte_cloud',
])

export const verificationFailed = 'Vérification anti-robot impossible ou expirée. Réessayez.'
let display
let current

export function attachCaptcha(show) {
  display = show
  return () => {
    if (display !== show) return
    display = null
    current?.cancel()
  }
}

export function requestCaptcha(command, port) {
  if (!port || !protectedCommands.has(command)) return null
  if (!display || current) throw verificationFailed
  return new Promise((resolve, reject) => {
    function finish(token, message) {
      if (current !== challenge) return
      clearTimeout(timer)
      current = null
      display?.(null)
      if (typeof token === 'string' && /^[!-~]{1,2048}$/.test(token)) resolve(token)
      else reject(message || verificationFailed)
    }
    const challenge = {
      origin: port === 'web' ? 'https://verification.clave.fr' : 'http://localhost:' + port,
      complete: token => finish(token),
      cancel: () => finish(null, 'Vérification anti-robot annulée.'),
    }
    const timer = setTimeout(() => finish(null), 180_000)
    current = challenge
    display(challenge)
  })
}
