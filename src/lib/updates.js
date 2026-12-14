import { errorMessage } from './tauri.js'

// Traduit une erreur du module de mise à jour en message compréhensible.
export function updateErrorMessage(cause) {
  const message = errorMessage(cause, 'La recherche de mise à jour est indisponible pour le moment.')
  // Le réseau d’abord : l’adresse du manifeste (latest.json) figure aussi dans ces erreurs.
  if (/error sending request|dns|timed? ?out|connect|network|offline|unreachable|certificate|tls/i.test(message)) {
    return 'Le serveur de mise à jour est injoignable. Vérifiez la connexion à Internet puis réessayez.'
  }
  if (/404|not found|latest\.json|manifest|valid release json|release json.*remote/i.test(message)) {
    return 'Aucune mise à jour publiée pour le moment.'
  }
  return message
}
