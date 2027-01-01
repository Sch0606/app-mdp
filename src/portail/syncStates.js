import { cloudAccountNotices } from '../lib/cloudSyncStatus.js'

// Libellé court, puis explication. `warn` signale une action attendue de l’utilisateur.
const states = {
  chargement: ['Vérification…', 'Lecture de l’état de la synchronisation.'],
  application: ['Dans Clave', 'Consultez l’état de chaque ordinateur dans Clave, sous Paramètres › Synchronisation.'],
  actif: ['Activée', 'Votre coffre chiffré se synchronise entre vos ordinateurs associés.'],
  pret: ['À associer', 'Ouvrez votre coffre dans Clave pour associer cet ordinateur.', true],
  suspendu: ['En pause', 'Reprenez la synchronisation dans les paramètres de Clave sur cet ordinateur.', true],
  reconnexion_requise: ['Reconnexion requise', cloudAccountNotices.reconnexion_requise, true],
  facteur_requis: ['À configurer', 'Dans Clave, ouvrez Paramètres › Synchronisation et cliquez sur « Synchroniser ce coffre » pour recevoir un code par e-mail.', true],
  indisponible: ['À vérifier', cloudAccountNotices.indisponible, true],
  non_configure: ['Indisponible', 'La synchronisation n’est pas disponible sur cet ordinateur.', true],
}

export function syncState(value) {
  const [label, text, warn = false] = states[value] || states.indisponible
  return { label, text, warn }
}
