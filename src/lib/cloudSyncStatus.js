const time = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' })
const blocked = new Set([
  'acces', 'session', 'preuve', 'ancienne', 'corrompu', 'incompatible',
  'trousseau', 'identite', 'stockage', 'taille', 'erreur',
])

export const cloudAccountNotices = {
  deconnecte: 'Connectez-vous à Clave Cloud depuis l’écran de verrouillage.',
  deconnecte_nettoyage_en_attente: 'Compte déconnecté sur cet appareil. Ouvrez Compte Cloud pour terminer le nettoyage du trousseau ou vous reconnecter.',
  expire: 'Session Cloud expirée. Reconnectez-vous depuis l’écran de verrouillage.',
  en_attente: 'Renouvellement de la session Clave Cloud en cours. Clave réessaiera automatiquement.',
  reprise_bloquee: 'Déverrouillez le trousseau système et relancez Clave, ou déconnectez cet appareil dans Compte Cloud.',
  effacement_incomplet: 'La déconnexion n’a pas pu être confirmée. Vérifiez le trousseau et réessayez depuis Compte Cloud.',
  facteur_requis: 'Compte connecté. Pour synchroniser, ajoutez une application d’authentification dans Compte Cloud › Sécurité du compte.',
  reconnexion_requise: 'Compte connecté. Pour synchroniser, déconnectez-vous puis reconnectez-vous avec votre mot de passe Cloud et le code de votre application.',
  indisponible: 'Impossible de vérifier la synchronisation. Vérifiez que vous utilisez le compte associé à ce coffre et que le trousseau système est accessible.',
  non_configure: 'La synchronisation Clave Cloud n’est pas configurée sur cet ordinateur.',
}

export function canResume(report) {
  return report.actif && !report.suspendu && report.etat !== 'suspendu' && !blocked.has(report.etat)
}

export function cloudSyncStatus({ report, busy, channel, offline, error, link }) {
  const state = report?.etat
  const account = report?.compte
  if (account) {
    if (['deconnecte', 'non_configure', 'deconnecte_nettoyage_en_attente'].includes(account)) return null
    if (account === 'en_attente') return { kind: 'pending', label: 'En attente' }
    if (account === 'facteur_requis') return { kind: 'pending', label: 'À configurer' }
    if (account === 'expire') return { kind: 'error', label: 'Session expirée' }
    return { kind: 'error', label: 'À vérifier' }
  }
  if (state === 'trousseau_mac') return { kind: 'pending', label: 'À configurer' }
  if (['indisponible', 'association_indisponible', 'ouverture_requise'].includes(state)) return { kind: 'pending', label: 'À vérifier' }
  if (state === 'connexion') return { kind: 'busy', label: 'Connexion…' }
  if (!report?.actif && link?.phase === 'validation') return { kind: 'pending', label: 'Code requis' }
  if (!report?.actif && ['association', 'expire', 'annule', 'mot_de_passe_incorrect'].includes(state)) return { kind: 'pending', label: 'À associer' }
  if (report?.suspendu || state === 'suspendu') return { kind: 'paused', label: 'En pause' }
  if (!report?.actif && state !== 'hors_ligne' && !blocked.has(state)) return null
  if (error) return { kind: 'error', label: 'À vérifier' }
  if (state === 'session') return { kind: 'error', label: 'Session expirée' }
  if (state === 'acces') return { kind: 'error', label: 'Accès refusé' }
  if (blocked.has(state)) return { kind: 'error', label: 'À vérifier' }
  if (offline) return { kind: 'offline', label: 'Hors ligne' }
  if (link) return { kind: 'busy', label: 'Association…' }
  if (busy) return { kind: 'busy', label: 'En cours…' }
  if (state === 'hors_ligne') return { kind: 'offline', label: 'Hors ligne' }
  if (['reconnexion', 'indisponible', 'deconnecte'].includes(channel)) {
    return { kind: 'offline', label: 'Reconnexion…' }
  }
  if (report.attente || ['attente', 'incertain', 'conflit'].includes(state)) {
    return { kind: 'pending', label: 'En attente' }
  }
  if (['connexion', 'connecte'].includes(channel) || state === 'initialisation') {
    return { kind: 'busy', label: 'Connexion…' }
  }
  if (report.derniere > 0) return { kind: 'ready', label: `À jour · ${time.format(report.derniere * 1000)}` }
  if (state === 'termine') return { kind: 'ready', label: 'À jour' }
  return { kind: 'pending', label: 'En attente' }
}
