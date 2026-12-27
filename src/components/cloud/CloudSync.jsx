export const messages = {
  recherche: 'Recherche du premier ordinateur…',
  association: 'Association en cours.',
  suspendu: 'Synchronisation en pause sur cet ordinateur.',
  inactif: 'Synchronisation désactivée.',
  inconnu: 'Connectez-vous au même compte sur le premier ordinateur et déverrouillez-le.',
  demande: 'Demande envoyée. Faites-la vérifier sur le premier ordinateur dans les cinq minutes.',
  invitation: 'Invitation enregistrée. Ouvrez-la directement sur le deuxième ordinateur.',
  verification: 'Ouvrez la vérification sur le deuxième ordinateur et rapportez sa réponse.',
  reponse: 'Remettez la réponse au premier ordinateur, puis actualisez après son accord.',
  accepte: 'Ordinateur autorisé.',
  refus: 'Demande refusée.',
  autorise: 'Cet ordinateur est autorisé.',
  attente: 'En attente de synchronisation ou d’autorisation.',
  hors_ligne: 'Hors ligne. Les modifications restent sur cet ordinateur.',
  incertain: 'Envoi à vérifier. Clave relira le coffre avant de réessayer.',
  termine: 'Synchronisation terminée.',
  conflit: 'Résolution des modifications concurrentes…',
  ancienne: 'Version inattendue. Vérifiez le registre sur le premier ordinateur.',
  session: 'Session expirée. Reconnectez-vous.',
  acces: 'Accès refusé. Vérifiez que cet ordinateur est toujours autorisé.',
  expire: 'Demande expirée. Recommencez la vérification.',
  preuve: 'La vérification de l’ordinateur a échoué.',
  corrompu: 'Le document distant est endommagé. Synchronisation suspendue.',
  incompatible: 'Impossible de réunir ces coffres en toute sécurité. Vos accès locaux sont conservés.',
  trousseau_mac: 'Pour associer ce Mac, Clave peut enregistrer ses clés de synchronisation dans le trousseau de session de macOS. Ces clés resteront hors d’iCloud.',
  trousseau: 'Clave ne peut pas accéder au trousseau système. Déverrouillez-le et autorisez Clave à y accéder, puis réessayez.',
  identite: 'Les clés de cet ordinateur sont absentes ou invalides. Vérifiez que vous utilisez la session système d’origine. Vos accès restent locaux.',
  stockage: 'Impossible de lire ou d’enregistrer les données de synchronisation sur cet ordinateur. Vérifiez les autorisations et l’espace disponible, puis réessayez.',
  taille: 'Le coffre dépasse la taille autorisée pour la synchronisation.',
  annule: 'Opération annulée.',
  erreur: 'Opération interrompue. Vérifiez les fichiers et les autorisations.',
}

const connection = {
  connexion: 'Connexion au service temps réel…',
  connecte: 'Temps réel connecté. Abonnement en cours…',
  abonne: 'Temps réel connecté. Abonnement privé actif.',
  distant: 'Modification distante détectée. Vérification en attente.',
  reconnexion: 'Reconnexion au service temps réel…',
  indisponible: 'Reconnexion en cours. Si le problème persiste, vérifiez votre connexion et votre session Cloud.',
  deconnecte: 'Temps réel déconnecté.',
}

export function CloudSync({ report, busy, error, run, realtime, automatic, link }) {
  const macKeychain = report?.etat === 'trousseau_mac'
  const action = (label, operation) => (
    <button className="secondary-button" disabled={busy || Boolean(link)} type="button" onClick={() => run(operation)}>{label}</button>
  )
  return (
    <article className="settings-card settings-card-wide" aria-label="Clave Cloud">
      <div><p className="section-label">Clave Cloud</p><h2>Ordinateurs et synchronisation</h2></div>
      <p className="settings-copy" role="status">
        {automatic ? 'Synchronisation automatique en cours…' :
          busy && report?.etat !== 'conflit' ? 'Vérification et synchronisation en cours…' :
          error || messages[report?.etat] || 'Consultez les demandes depuis un ordinateur connecté.'}
        {report?.derniere > 0 && <> Dernière synchronisation réussie le {new Date(report.derniere * 1000).toLocaleString('fr-FR')}.</>}
      </p>
      {report?.actif && <p className="settings-copy" aria-live="polite">{connection[realtime]}</p>}
      {report?.etat === 'autorise' && !report.actif && !report.suspendu && <p className="settings-copy">Synchronisation désactivée. Les modifications restent locales.</p>}
      {report?.attente && <p className="settings-copy">Modifications en attente.</p>}
      <div className="settings-actions">
        {action('Actualiser les ordinateurs', 'actualiser')}
        {report?.disponible && macKeychain && !link && action('Utiliser le trousseau de session', 'connecter_avec_trousseau')}
        {report?.disponible && !report.actif && !macKeychain && (report.suspendu
          ? action('Reprendre la synchronisation', 'reactiver')
          : action('Synchroniser ce coffre', 'connecter'))}
        {report?.actif && report.admin && action('Ajouter un ordinateur', { association: 'offrir' })}
        {report?.actif && action('Synchroniser maintenant', 'reprendre')}
        {report?.actif && action('Mettre en pause', 'suspendre')}
      </div>
      {report?.demandes?.map(([id, name]) => (
        <div className="settings-actions" key={id}>
          <strong>{name} · Membre</strong>
          {action('Vérifier la demande', { verifier: id })}
          {action('Refuser', { refuser: id })}
        </div>
      ))}
      {report && !macKeychain && <details>
        <summary className="settings-copy">Association manuelle par fichiers</summary>
        <p className="settings-copy">Transférez les fichiers de vérification directement entre vos deux ordinateurs sur un support de confiance. N’acceptez que la réponse provenant de votre deuxième ordinateur.</p>
        <div className="settings-actions">
          {report.admin && action('Créer une invitation', 'inviter')}
          {!report.admin && !report.actif && <>
            {action('Ouvrir une invitation', 'demander')}
            {action('Répondre à la vérification', 'repondre')}
          </>}
          {report.verification && action('Vérifier la réponse et autoriser', 'accepter')}
        </div>
      </details>}
    </article>
  )
}
