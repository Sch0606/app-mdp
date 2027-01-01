import { ExternalLink } from '../ui/icons.js'
import { cloudAccountNotices } from '../../lib/cloudSyncStatus.js'

export const messages = {
  suspendu: 'Synchronisation en pause sur cet ordinateur.',
  inactif: 'Synchronisation désactivée.',
  inconnu: 'Compte connecté. Choisissez « Synchroniser ce coffre » pour reprendre la connexion.',
  indisponible: 'Ce compte ne dispose pas encore des données chiffrées nécessaires. Si votre coffre utilisait une ancienne version de Clave, il doit se synchroniser une fois après la mise à jour.',
  association_indisponible: 'Votre coffre est à jour. La connexion d’un nouvel ordinateur est temporairement indisponible. Clave réessaiera automatiquement.',
  ouverture_requise: 'Votre coffre est à jour. Pour permettre la connexion d’un nouvel ordinateur, déverrouillez le coffre avec votre mot de passe maître à la prochaine ouverture.',
  demande: 'Demande envoyée. Faites-la vérifier sur le premier ordinateur dans les cinq minutes.',
  invitation: 'Invitation enregistrée. Ouvrez-la directement sur le deuxième ordinateur.',
  verification: 'Ouvrez la vérification sur le deuxième ordinateur et rapportez sa réponse.',
  reponse: 'Remettez la réponse au premier ordinateur, puis actualisez après son accord.',
  refus: 'Demande refusée.',
  hors_ligne: 'Hors ligne. Les modifications restent sur cet ordinateur.',
  incertain: 'Envoi à vérifier. Clave relira le coffre avant de réessayer.',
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
  erreur: 'Opération interrompue. Vérifiez les fichiers et les autorisations.',
}

export function CloudSync({ account: portal, report, busy, error, run, link }) {
  const macKeychain = report?.etat === 'trousseau_mac'
  const account = report?.compte
  const notice = error || (account ? cloudAccountNotices[account] || cloudAccountNotices.indisponible : messages[report?.etat])
  const action = (label, operation) => (
    <button className="secondary-button" disabled={busy || Boolean(link)} type="button" onClick={() => run(operation)}>{label}</button>
  )
  return (
    <article className="settings-card settings-card-wide" aria-label="Clave Cloud">
      <div><p className="section-label">Clave Cloud</p><h2>Ordinateurs et synchronisation</h2></div>
      {!link && notice && <p className="settings-copy" role="status">{notice}</p>}
      {report?.derniere > 0 && <p className="settings-copy">Dernière synchronisation réussie le {new Date(report.derniere * 1000).toLocaleString('fr-FR')}.</p>}
      {report?.etat === 'autorise' && !report.actif && !report.suspendu && <p className="settings-copy">Synchronisation désactivée. Les modifications restent locales.</p>}
      <div className="settings-actions">
        <button className="secondary-button" disabled={portal.opening || Boolean(link)} type="button" onClick={portal.open}>
          {portal.manage ? 'Gérer mon compte' : 'Se connecter'} <ExternalLink size={15} />
        </button>
        {action('Actualiser les ordinateurs', account ? 'statut' : 'actualiser')}
        {account === 'facteur_requis' && action('Synchroniser ce coffre', 'code_email')}
        {report?.disponible && macKeychain && !link && action('Utiliser le trousseau de session', 'connecter_avec_trousseau')}
        {report?.disponible && !report.actif && !macKeychain && (report.suspendu
          ? action('Reprendre la synchronisation', 'reactiver')
          : action('Synchroniser ce coffre', 'connecter'))}
        {report?.actif && action('Synchroniser maintenant', 'reprendre')}
        {report?.actif && action('Mettre en pause', 'suspendre')}
      </div>
      {report?.actif && report.admin && report.etat === 'termine' &&
        <p className="settings-copy">Sur un nouvel ordinateur, connectez-vous au même compte, ouvrez le coffre avec le même mot de passe maître et saisissez le code à 6 chiffres. Le premier ordinateur peut rester éteint.</p>}
      {report?.demandes?.map(([id, name]) => (
        <div className="settings-actions" key={id}>
          <strong>{name} · Membre</strong>
          {action('Vérifier la demande', { verifier: id })}
          {action('Refuser', { refuser: id })}
        </div>
      ))}
      {report && !account && !macKeychain && <details>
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
