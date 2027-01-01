import { ChevronRight, Laptop, RefreshCw } from '../components/ui/icons.js'
import { syncState } from './syncStates.js'

// Lecture seule : la pause et la reprise se font dans l’application, coffre ouvert.
export function PortalSync({ sync, onSection }) {
  const state = syncState(sync)
  return (
    <section className="portal-card">
      <div className="portal-row" role="status">
        <span className="portal-icon"><RefreshCw size={19} /></span>
        <div>
          <h2>{sync === 'application' ? 'Synchronisation du coffre' : 'Cet ordinateur'} <span className="portal-state" data-warn={state.warn}>{state.label}</span></h2>
          <p>{state.text}</p>
          {sync === 'facteur_requis' && (
            <button type="button" className="primary-button" onClick={() => onSection('security')}>Configurer la vérification <ChevronRight size={15} /></button>
          )}
        </div>
      </div>
      <div className="portal-row">
        <span className="portal-icon"><Laptop size={19} /></span>
        <div>
          <h2>Vos ordinateurs</h2>
          <p>Retrouvez les ordinateurs autorisés à synchroniser votre coffre.</p>
          <button type="button" className="secondary-button" onClick={() => onSection('devices')}>Voir les appareils <ChevronRight size={15} /></button>
        </div>
      </div>
    </section>
  )
}
