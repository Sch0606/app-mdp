const time = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' })
const blocked = new Set([
  'acces', 'session', 'preuve', 'ancienne', 'corrompu', 'incompatible',
  'trousseau', 'identite', 'stockage', 'taille', 'erreur',
])

export const cloudAccountNotices = {
  deconnecte: 'Connectez-vous à Clave Cloud dans votre navigateur.',
  deconnecte_nettoyage_en_attente: 'Compte déconnecté sur cet appareil. Ouvrez le portail Clave pour terminer le nettoyage du trousseau ou vous reconnecter.',
  expire: 'Session Cloud expirée. Reconnectez-vous dans votre navigateur.',
  en_attente: 'Renouvellement de la session Clave Cloud en cours. Clave réessaiera automatiquement.',
  reprise_bloquee: 'Déverrouillez le trousseau système et relancez Clave, ou déconnectez cet appareil sur le portail Clave.',
  effacement_incomplet: 'La déconnexion n’a pas pu être confirmée. Vérifiez le trousseau et réessayez depuis le portail Clave.',
  facteur_requis: 'Compte connecté. Cliquez sur « Synchroniser ce coffre » pour recevoir un code par e-mail.',
  reconnexion_requise: 'Compte connecté. Pour synchroniser, déconnectez-vous puis reconnectez-vous avec votre mot de passe Cloud.',
  indisponible: 'Impossible de vérifier la synchronisation. Vérifiez que vous utilisez le compte associé à ce coffre et que le trousseau système est accessible.',
  non_configure: 'La synchronisation Clave Cloud n’est pas configurée sur cet ordinateur.',
}

export function canResume(report) {
  return report.actif && !report.suspendu && report.etat !== 'suspendu' && !blocked.has(report.etat)
}

// Une session Cloud ouverte ne suffit pas pour synchroniser ce coffre.
export function profileCloudStatus(account, { report, indicator, error }) {
  const notice = cloudAccountNotices[account.connected ? report?.compte : account.status]
  if (!account.status || account.status === 'en_attente') return { label: 'Vérification en cours…', notice }
  if (!account.connected) return { label: account.manage ? 'Cloud à vérifier' : 'Cloud inactif', notice }
  if (report?.suspendu || report?.etat === 'suspendu') return { label: 'Cloud en pause' }
  if (error || indicator?.kind === 'error') {
    return { label: 'Cloud à vérifier', notice: notice || 'Consultez les détails dans Paramètres › Synchronisation.' }
  }
  if (!report || report.etat === 'connexion') return { label: 'Vérification en cours…' }
  return {
    label: report.actif ? 'Cloud actif' : 'Cloud inactif',
    active: Boolean(report.actif),
    notice: notice || indicator?.label,
  }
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
  if (state === 'indisponible') return { kind: 'pending', label: 'À vérifier' }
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
  // Les avertissements d’association surviennent après la synchronisation réussie du coffre.
  if (['termine', 'association_indisponible', 'ouverture_requise'].includes(state)) return { kind: 'ready', label: 'À jour' }
  return { kind: 'pending', label: 'En attente' }
}
