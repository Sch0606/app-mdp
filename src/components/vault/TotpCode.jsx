import { useTotp } from '../../hooks/useTotp.js'
import { ShieldCheck } from '../ui/icons.js'

export function TotpCode({ entry, onCopy }) {
  const { container, code, remaining, failed } = useTotp(entry)
  const label = `le code temporaire de ${entry.plateforme}`
  const copy = () => onCopy(entry)

  return (
    <span ref={container} className={`entry-totp-code${failed ? ' totp-actions' : ''}`}>
      {!failed ? (
        <button type="button" className="totp-value" onClick={copy} aria-label={`Copier ${label}`} title="Copier le code temporaire">
          <ShieldCheck className="entry-totp-shield" size={17} strokeWidth={2.2} />
          <span className={code ? 'entry-totp-pill' : 'totp-pending'} aria-hidden={!code}>
            {code ? `${code.slice(0, 3)} ${code.slice(3)}` : '••• •••'}
          </span>
          <small>{code ? `${remaining} s` : '…'}</small>
        </button>
      ) : (
        <>
          <span title="Nouvelle tentative automatique. Si le problème persiste, vérifiez la clé 2FA.">Indisponible</span>
          <button type="button" onClick={copy} aria-label={`Copier ${label}`}>Copier</button>
        </>
      )}
    </span>
  )
}
