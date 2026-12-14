import { useState } from 'react'
import { Switch } from '../ui/index.js'
import { Info, RefreshCw } from '../ui/icons.js'

// Précision propre au système pour le remplissage des applications de bureau.
function desktopAutofillNote({ desktopPlatform, desktopEnabled, desktopNeedsPermission }) {
  if (desktopPlatform === 'macos' && desktopNeedsPermission) {
    return 'Dans Réglages Système › Confidentialité et sécurité › Accessibilité, autorisez Clave puis revenez ici.'
  }
  if (desktopPlatform === 'macos' && !desktopEnabled) return 'macOS vous demandera d’autoriser Clave dans les réglages d’accessibilité.'
  if (desktopPlatform === 'macos') return 'Si les suggestions ne s’affichent pas, maintenez la touche Option (⌥) et cliquez dans le champ. Choisissez « Identifiant » ou « Mot de passe ». Vérifiez que la saisie est masquée avant de confirmer un mot de passe.'
  if (desktopPlatform === 'linux') return 'Sous Wayland, les suggestions s’affichent au centre de l’écran si la position du champ est inconnue.'
  if (desktopPlatform === 'windows') return 'Si Windows ne reconnaît pas le champ, choisissez « Identifiant » ou « Mot de passe ». Avant de confirmer un mot de passe, vérifiez que le champ masque la saisie. Les applications lancées en tant qu’administrateur peuvent bloquer le remplissage.'
  return ''
}

function statusLabel(autofill, busy) {
  if (busy) return 'Mise à jour…'
  if (!autofill.desktopSupported) return 'Indisponible'
  if (autofill.desktopNeedsPermission) return 'Autorisation requise'
  return autofill.desktopEnabled ? 'Activé' : 'Désactivé'
}

export function DesktopAutofillSettings({ autofill, onAction }) {
  const [desktopBusy, setDesktopBusy] = useState(false)
  const desktopNote = desktopAutofillNote(autofill)

  async function toggleDesktop(enabled) {
    setDesktopBusy(true)
    try {
      await onAction('set-desktop-autofill-enabled', enabled)
    } finally {
      setDesktopBusy(false)
    }
  }

  return (
    <article className="settings-card settings-card-wide" aria-labelledby="desktop-autofill-heading">
      <div className="autofill-heading">
        <div><p className="section-label">Sur cet ordinateur</p><h2 id="desktop-autofill-heading">Applications de bureau <span className="beta-badge">BETA</span></h2></div>
        <span role="status" className={`service-status ${autofill.desktopEnabled && !autofill.desktopNeedsPermission ? 'ready' : ''}`}>
          {statusLabel(autofill, desktopBusy)}
        </span>
      </div>
      <div className="settings-switch">
        <label htmlFor="toggle-desktop-autofill">
          <strong>Proposer les comptes enregistrés</strong>
          <small>{autofill.desktopSupported
            ? 'Sélectionnez un champ de connexion, puis choisissez un compte pour le remplir.'
            : 'Le remplissage des applications n’est pas disponible sur ce système.'}</small>
        </label>
        <Switch id="toggle-desktop-autofill" checked={autofill.desktopEnabled} disabled={desktopBusy || !autofill.desktopSupported} onChange={toggleDesktop} />
      </div>
      {autofill.desktopSupported && (
        <div className={`desktop-autofill-guide${autofill.desktopNeedsPermission ? ' warning' : ''}`}>
          <Info size={16} />
          <div>
            {autofill.desktopNeedsPermission ? (
              <><p>{desktopNote}</p><button className="text-button" type="button" onClick={() => onAction('refresh-desktop-permission')}><RefreshCw size={14} /> Vérifier l’autorisation</button></>
            ) : (
              <>
                <p>Dans la fiche de l’accès, indiquez le nom de l’application ou son site. Après l’identifiant, Clave propose le même compte en premier pour le mot de passe.</p>
                {desktopNote && <p>{desktopNote}</p>}
              </>
            )}
          </div>
        </div>
      )}
    </article>
  )
}
