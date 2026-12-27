import { useEffect, useState } from 'react'
import { Dialog } from '../overlays/Dialog.jsx'
import { taskSlot } from '../overlays/TaskPanel.jsx'
import { messages } from './CloudSync.jsx'

const steps = {
  connexion: ['Synchronisation', 'Vérification de cet ordinateur…'],
  trousseau_mac: ['Associer ce Mac', messages.trousseau_mac],
  recherche: ['Recherche du coffre', 'Ouvrez le coffre sur le premier ordinateur avec le même compte Cloud. Laissez les deux coffres ouverts pour comparer les codes.'],
  offre: ['Un ordinateur demande l’accès', 'Attendez que le code apparaisse sur les deux écrans. Si vous n’êtes pas à l’origine de cette demande, annulez.'],
  demande: ['Ordinateur trouvé', 'Préparation de la vérification des deux ordinateurs…'],
  defi: ['Vérifiez le second ordinateur', 'Comparez tous les groupes du code. S’ils sont identiques, confirmez sur le second ordinateur.'],
  confirmer: ['Est-ce le même code ?', 'Comparez chaque groupe avec le premier ordinateur. Si un seul caractère diffère, annulez. Après autorisation, les deux ordinateurs partageront tous leurs accès et leurs catégories.'],
  comparer: ['Autoriser ce nouvel ordinateur ?', 'Si les deux codes sont identiques, vous pouvez autoriser le second ordinateur à lire et modifier le coffre.'],
  attente: ['En attente de votre accord', 'Sur le premier ordinateur, cliquez sur « Autoriser cet ordinateur » si le code est identique.'],
  accepte: ['Ordinateur autorisé', 'Laissez le second ordinateur ouvert pendant la réception du coffre.'],
  termine: ['Coffre synchronisé', 'Les accès et les catégories des deux coffres sont réunis. Les prochaines modifications seront synchronisées automatiquement.'],
  interrompu: ['Synchronisation en attente', 'Vérifiez la connexion et l’autorisation sur le premier ordinateur, puis réessayez.'],
}

export function CloudPairing({ link, busy, closeLink, run, error }) {
  // Le coffre et les paramètres sont chargés à la demande. Attendre leur
  // point d’ancrage pour que le bouton de verrouillage reste accessible.
  const [slot, setSlot] = useState(null)
  useEffect(() => {
    const locate = () => setSlot(taskSlot())
    const observer = new MutationObserver(locate)
    observer.observe(document.body, { childList: true, subtree: true })
    locate()
    return () => observer.disconnect()
  }, [])
  if (!link || !slot?.isConnected || slot !== taskSlot()) return null
  const { phase, code } = link
  const [title, description] = steps[phase] || ['Synchronisation interrompue', error || messages[phase] || messages.erreur]
  const done = phase === 'accepte' || phase === 'termine'
  const confirm = phase === 'confirmer' || phase === 'comparer'
  const macKeychain = phase === 'trousseau_mac'
  const retry = ['interrompu', 'expire', 'hors_ligne', 'incertain', 'erreur', 'trousseau', 'stockage'].includes(phase)
  const waiting = Boolean(steps[phase]) && !done && !retry && !macKeychain
  const accept = () => run({ association: phase === 'confirmer' ? { rejoindre: code } : { autoriser: code } })
  return (
    <Dialog open title={title} labelledBy="cloud-pairing-title" description={description}
      dismissible={!busy} onClose={closeLink}
      actions={<>
        <button type="button" className={done ? 'primary-button' : 'secondary-button'} disabled={busy} onClick={closeLink}>
          {macKeychain ? 'Plus tard' : waiting ? 'Annuler' : 'Retour au coffre'}
        </button>
        {macKeychain && <button type="button" className="primary-button" disabled={busy} onClick={() => run('connecter_avec_trousseau')}>
          Utiliser le trousseau de session
        </button>}
        {confirm && code && <button type="button" className="primary-button" disabled={busy} onClick={accept}>
          {phase === 'confirmer' ? 'Les codes sont identiques' : 'Autoriser cet ordinateur'}
        </button>}
        {retry && <button type="button" className="primary-button" disabled={busy} onClick={() => run('connecter')}>Réessayer</button>}
      </>}>
      {code && <code className="cloud-comparison" aria-label="Code de comparaison">
        {code.split(' ').map((group, i) => <span key={i}>{group}</span>)}
      </code>}
      {waiting && phase !== 'connexion' && <p className="settings-copy">La demande expire après cinq minutes. Aucun code à saisir.</p>}
    </Dialog>
  )
}
