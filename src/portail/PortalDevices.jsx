import { useCallback, useEffect, useRef, useState } from 'react'
import { portal } from '../lib/cloudPortal.js'
import { ChevronRight, Laptop, RefreshCw } from '../components/ui/icons.js'

const systems = { windows: 'Windows', macos: 'macOS', linux: 'Linux' }
const failure = 'Liste indisponible. Réessayez dans un instant.'
const notices = {
  serveur_ancien: 'Le serveur Clave Cloud doit être mis à jour pour afficher les dates et gérer les ordinateurs.',
  validation_requise: 'Pour gérer vos ordinateurs, activez la validation en deux étapes avec une application, puis reconnectez-vous.',
  ancienne: 'La liste a changé. Actualisez-la avant de confirmer une nouvelle action.',
  incertain: 'La confirmation a été interrompue. Actualisez la liste avant de réessayer.',
  verrouille: 'Votre coffre est verrouillé. Déverrouillez-le dans Clave, puis rouvrez le portail depuis votre compte.',
  inconnu: 'Cet ordinateur n’est pas encore associé. Ouvrez votre coffre dans Clave pour démarrer la synchronisation.',
  indisponible: 'La synchronisation n’est pas disponible dans cette installation de Clave.',
  hors_ligne: 'Vous êtes hors ligne. Vérifiez votre connexion, puis réessayez.',
  session: 'La session Cloud a expiré sur cet ordinateur. Reconnectez-vous pour consulter vos appareils.',
  acces: 'Cet ordinateur n’est plus autorisé à synchroniser le coffre.',
  trousseau: 'Clave ne peut pas accéder au trousseau système. Déverrouillez-le, puis réessayez.',
  trousseau_mac: 'Terminez l’association de ce Mac dans Clave › Paramètres › Synchronisation.',
  facteur_requis: 'Validez d’abord le code reçu par e-mail depuis les paramètres de synchronisation de Clave.',
}
const date = seconds => new Date(seconds * 1000).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })
const lastSync = seconds => new Date(seconds * 1000).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' })
const decisions = {
  promouvoir: ['Nommer administrateur', 'Cet ordinateur pourra associer et retirer des ordinateurs, gérer les rôles et restaurer les sauvegardes. Mettez tous les postes à jour avant de continuer.', 'Droits accordés. Sur ce poste, synchronisez puis rouvrez le coffre avec le mot de passe maître.'],
  retrograder: ['Retirer le rôle administrateur', 'Cet ordinateur pourra toujours synchroniser le coffre. Il perdra ses droits de gestion.', 'Cet ordinateur est maintenant membre.'],
  revoquer: ['Révoquer l’accès', 'Cet ordinateur ne recevra plus de mises à jour du coffre. Sa copie locale restera accessible. Les clés seront renouvelées et les anciennes sauvegardes Cloud deviendront inaccessibles. Conservez une sauvegarde indépendante.', 'Accès révoqué. En cas de vol, changez les mots de passe qui ont pu être consultés.'],
}

export function PortalDevices({ onSection }) {
  const [computers, setComputers] = useState([])
  const [state, setState] = useState('chargement')
  const [error, setError] = useState('')
  const [pending, setPending] = useState(null)
  const [notice, setNotice] = useState('')
  const current = useRef(0)

  const load = useCallback(async (change = null) => {
    const request = ++current.current
    setState('chargement')
    setError('')
    setNotice('')
    setPending(null)
    try {
      if (change) {
        const result = await portal.invoke('modifier_ordinateur_cloud', change)
        if (request !== current.current) return
        if (result?.ordinateurs?.etat !== 'modifie') {
          throw notices[result?.ordinateurs?.etat] || 'Modification non confirmée. Actualisez la liste et vérifiez vos droits ainsi que la validation en deux étapes.'
        }
        setNotice(decisions[change.decision][2])
        setComputers([])
      }
      // Sans facteur, le registre refuserait la lecture sans expliquer pourquoi.
      const sync = await portal.invoke('statut_cloud', { synchronisation: true })
      const reply = sync === 'facteur_requis' ? null : await portal.invoke('lister_ordinateurs_cloud')
      if (request !== current.current) return
      setComputers(reply?.ordinateurs?.liste || [])
      setState(reply ? reply.ordinateurs?.etat || 'echec' : sync)
    } catch (reason) {
      if (request !== current.current) return
      setComputers([])
      setState('echec')
      setError(typeof reason === 'string' ? reason : failure)
    }
  }, [])

  useEffect(() => {
    if (portal.direct) return
    load()
    return () => { current.current++ }
  }, [load])

  if (portal.direct) {
    return (
      <section className="portal-card">
        <div className="portal-row">
          <span className="portal-icon"><Laptop size={19} /></span>
          <div>
            <h2>Gérer mes ordinateurs</h2>
            <p>Pour afficher la liste, Clave doit vérifier la signature d’un ordinateur associé.</p>
            <ol className="portal-steps">
              <li>Déverrouillez votre coffre dans l’application Clave.</li>
              <li>Ouvrez <strong>Mon profil › Compte › Gérer mon compte</strong>.</li>
              <li>Dans le nouvel onglet, choisissez <strong>Appareils</strong>.</li>
            </ol>
            <p>Utilisez un ordinateur administrateur pour modifier les rôles ou révoquer un accès.</p>
          </div>
        </div>
      </section>
    )
  }

  const loading = state === 'chargement'
  const principal = computers.some(pc => pc.courant && pc.principal)
  const admin = state === 'autorise' && principal
  const verify = state === 'validation_requise' && principal
  return (
    <section className="portal-card" aria-busy={loading}>
      {notice && <p className="portal-device-notice" role="status">{notice}</p>}
      {computers.length > 0 && (state === 'serveur_ancien' || verify) && (
        <p className="settings-copy" role="status">{notices[state]}</p>
      )}
      {computers.length > 0 && (
        <ul className="portal-devices" aria-label="Ordinateurs autorisés">
          {computers.map((computer, index) => (
            <li className="portal-row" key={computer.cible || index}>
              <span className="portal-icon"><Laptop size={19} /></span>
              <div>
                <h2>
                  <bdi>{computer.modele || computer.nom}</bdi>
                  {computer.courant && <span className="portal-state">Cet ordinateur</span>}
                </h2>
                <p>{[systems[computer.systeme], !computer.modele && 'Modèle indisponible', computer.principal ? 'Administrateur' : 'Membre', computer.depuis > 0 && `Accès créé le ${date(computer.depuis)}`].filter(Boolean).join(' · ')}</p>
                {computer.derniere > 0 && <p>Dernière synchronisation le {lastSync(computer.derniere)}</p>}
                {admin && !computer.courant && computer.cible && (
                  pending?.cible === computer.cible
                    ? <div className="portal-device-confirm">
                      <strong>{decisions[pending.decision][0]} pour <bdi>{computer.modele || computer.nom}</bdi> ?</strong>
                      <p>{decisions[pending.decision][1]}</p>
                      <div className="portal-device-actions">
                        <button className="secondary-button" type="button" disabled={loading} onClick={() => setPending(null)}>Annuler</button>
                        <button className="primary-button" type="button" disabled={loading} onClick={() => load(pending)}>Confirmer</button>
                      </div>
                    </div>
                    : <>
                      {!computer.derniere && <p>Mettez Clave à jour sur cet ordinateur et synchronisez-le pour modifier son rôle.</p>}
                      <div className="portal-device-actions">
                        {[computer.principal ? 'retrograder' : 'promouvoir', 'revoquer'].map(decision => (
                          <button key={decision} className={decision === 'revoquer' ? 'text-button portal-revoke' : 'secondary-button'}
                            disabled={loading || (decision !== 'revoquer' && !computer.derniere)}
                            type="button" onClick={() => setPending({ cible: computer.cible, decision })}>{decisions[decision][0]}</button>
                        ))}
                      </div>
                    </>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {loading && !computers.length && <p role="status">Lecture des ordinateurs…</p>}
      {!loading && !computers.length && <p role={error ? 'alert' : 'status'}>{error || notices[state] || failure}</p>}
      {state === 'facteur_requis' || verify
        ? <button type="button" className="secondary-button" onClick={() => onSection('security')}>Ajouter une application <ChevronRight size={15} /></button>
        : <button type="button" className="secondary-button" disabled={loading} onClick={() => load()}><RefreshCw size={15} /> Actualiser</button>}
    </section>
  )
}
