import { AlertCircle, CheckCircle2, ChevronRight, Laptop, RefreshCw, Shield } from '../components/ui/icons.js'
import { syncState } from './syncStates.js'

export function PortalOverview({ emailSync, session, status, active, sync, onSection, locked, offerSetup, onSetup }) {
  const state = syncState(sync)
  const attention = !['connecte', 'connecte_persistant'].includes(status)
  const missing = emailSync || sync === 'facteur_requis'
  const browser = sync === 'application'
  const verified = browser ? !emailSync : ['actif', 'suspendu', 'pret'].includes(sync)
  const security = {
    id: 'security', Icon: Shield, title: 'Vérification en deux étapes',
    action: browser ? 'Voir la vérification en deux étapes' : missing ? 'Configurer la vérification en deux étapes' : 'Gérer la vérification en deux étapes',
    text: missing ? 'Une application d’authentification est requise pour récupérer votre compte.'
      : verified ? 'Un code à 6 chiffres est demandé à chaque nouvelle connexion.'
        : 'Vérifiez l’application qui génère vos codes de connexion.',
    badge: missing ? (browser ? 'Désactivée' : 'Configurer') : verified ? 'Activée' : null,
    warn: browser && missing,
  }
  const synchronisation = {
    id: 'sync', Icon: RefreshCw, title: 'Synchronisation', action: 'Voir la synchronisation',
    text: sync === 'facteur_requis' ? 'Un code vous sera envoyé par e-mail depuis Clave.' : state.text,
    badge: sync === 'facteur_requis' ? 'En attente' : state.label, warn: state.warn,
  }
  const devices = {
    id: 'devices', Icon: Laptop, title: 'Ordinateurs autorisés', action: 'Voir les ordinateurs autorisés',
    text: browser ? 'Consultez et gérez vos ordinateurs depuis Clave.' : 'Vérifiez quels ordinateurs peuvent synchroniser votre coffre.',
  }
  return (
    <>
      <section className="portal-card portal-session" data-attention={attention} role="status">
        <span className="portal-icon">
          {attention ? <AlertCircle size={23} /> : <CheckCircle2 size={23} />}
        </span>
        <div>
          <h2>{session[0]}</h2>
          <p>{session[1]}</p>
        </div>
      </section>
      {active && offerSetup && !verified ? (
        <section className="portal-card portal-setup-offer" aria-labelledby="setup-offer-title">
          <span className="portal-icon"><Shield size={22} /></span>
          <div>
            <h2 id="setup-offer-title">Activer la validation en deux étapes ?</h2>
            <p>À chaque nouvelle connexion, vous saisirez aussi un code à six chiffres généré par votre application d’authentification.</p>
            <div className="portal-setup-actions">
              <button type="button" className="primary-button" disabled={locked} onClick={() => onSetup(true)}>Configurer maintenant</button>
              <button type="button" className="text-button" disabled={locked} onClick={() => onSetup(false)}>Plus tard</button>
            </div>
          </div>
        </section>
      ) : active && (
        <section className="portal-card portal-links" aria-label="Gestion du compte">
          {(missing ? [security, synchronisation, devices] : [synchronisation, security, devices]).map(({ id, Icon, title, action, text, badge, warn }) => (
            <button key={id} type="button" disabled={locked} onClick={() => onSection(id)}
              aria-label={action} aria-describedby={badge ? `detail-${id} badge-${id}` : `detail-${id}`}>
              <span className="portal-icon"><Icon size={20} /></span>
              <strong>{title}</strong>
              <span className="portal-detail" id={`detail-${id}`}>{text}</span>
              {badge && <span id={`badge-${id}`} className="portal-state" data-warn={warn}
                data-action={id === 'security' && missing && !browser}>{badge}</span>}
              <ChevronRight size={18} />
            </button>
          ))}
        </section>
      )}
    </>
  )
}
