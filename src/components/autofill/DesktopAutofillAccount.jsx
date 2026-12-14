import { ArrowLeft, ChevronRight, EyeOff, KeyRound, UserRound } from '../ui/icons.js'
import { pressHandlers } from '../../lib/autofillPress.js'

export function DesktopAutofillAccount({ account, manual, confirming, onConfirmChange, onFill, busy }) {
  const { category, label, username } = account
  const name = `${label} · ${category} — ${username || 'Sans identifiant'}`
  const identity = (
    <>
      <span className="desktop-autofill-mark" aria-hidden="true">
        {confirming ? <EyeOff size={17} /> : Array.from(label || username || '?')[0].toLocaleUpperCase('fr')}
      </span>
      <span className="desktop-autofill-account">
        <span><strong>{confirming ? 'La saisie est-elle masquée ?' : label || 'Sans nom'}</strong>{!confirming && <span>{category}</span>}</span>
        <small>{username || (confirming ? label : 'Sans identifiant')}</small>
      </span>
    </>
  )

  if (!manual) {
    return (
      <button className="desktop-autofill-row" type="button" disabled={busy} title={name} {...pressHandlers(() => onFill())}>
        {identity}
        <ChevronRight size={16} />
      </button>
    )
  }

  // La confirmation change de côté pour éviter qu’un double clic
  // sur « Mot de passe » ne valide aussi la saisie.
  return (
    <div className="desktop-autofill-manual" role="group" aria-label={name}>
      <div className="desktop-autofill-identity" title={name} aria-live="polite">{identity}</div>
      {confirming ? (
        <div className="desktop-autofill-actions" key="confirm">
          <button type="button" className="desktop-autofill-confirm" disabled={busy} {...pressHandlers(() => onFill('password'))}>
            <KeyRound size={15} /> Oui, remplir
          </button>
          <button type="button" disabled={busy} {...pressHandlers(() => onConfirmChange(false))}>
            <ArrowLeft size={15} /> Retour
          </button>
        </div>
      ) : (
        <div className="desktop-autofill-actions" key="choose">
          <button type="button" disabled={busy || !username?.trim()} {...pressHandlers(() => onFill('username'))}>
            <UserRound size={15} /> Identifiant
          </button>
          <button type="button" disabled={busy} {...pressHandlers(() => onConfirmChange(true))}>
            <KeyRound size={15} /> Mot de passe
          </button>
        </div>
      )}
    </div>
  )
}
