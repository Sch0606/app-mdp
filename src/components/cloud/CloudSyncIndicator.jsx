import { AlertCircle, ChevronRight, Clock3, RefreshCw } from '../ui/index.js'

export function CloudSyncIndicator({ status: { kind, label }, onOpen }) {
  const Icon = kind === 'error' || kind === 'offline' ? AlertCircle
    : kind === 'paused' || kind === 'pending' ? Clock3 : RefreshCw
  const description = `Synchronisation, ${label}`
  return (
    <button className="sync-indicator" data-state={kind} type="button" onClick={onOpen}
      aria-label={description} title={`${description} · Ouvrir les réglages`}>
      <span className="sync-symbol"><Icon size={20} className={kind === 'busy' ? 'spin' : undefined} /></span>
      <span className="sync-copy">Synchronisation<small>{label}</small></span>
      <ChevronRight className="sync-chevron" size={15} />
    </button>
  )
}
