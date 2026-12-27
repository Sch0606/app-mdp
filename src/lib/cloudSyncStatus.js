const time = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' })
const blocked = new Set([
  'acces', 'session', 'preuve', 'ancienne', 'corrompu', 'incompatible',
  'trousseau', 'identite', 'stockage', 'taille', 'erreur',
])

export function canResume(report) {
  return report.actif && !report.suspendu && report.etat !== 'suspendu' && !blocked.has(report.etat)
}

export function cloudSyncStatus({ report, busy, channel, offline, error, link }) {
  const state = report?.etat
  if (report?.suspendu || state === 'suspendu') return { kind: 'paused', label: 'En pause' }
  if (!report?.actif && state !== 'hors_ligne') return null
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
