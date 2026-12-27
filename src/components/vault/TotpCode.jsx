import { useTotp } from '../../hooks/useTotp.js'
import { ShieldCheck } from '../ui/icons.js'

export function TotpCode({ entry, onCopy }) {
  const { container, code, remaining, reveal, failed } = useTotp(entry)
  const label = `le code temporaire de ${entry.plateforme}`
  const copy = () => onCopy(entry)

  return (
    <span ref={container} className={`entry-totp-code${reveal ? ' totp-actions' : ''}`}>
      {!reveal ? (
        <button type="button" className="totp-value" onClick={copy} aria-label={`Copier ${label}`} title="Copier le code temporaire">
          <ShieldCheck className="entry-totp-shield" size={17} strokeWidth={2.2} />
          <span className={code ? 'entry-totp-pill' : 'totp-pending'} aria-hidden={!code}>
            {code ? `${code.slice(0, 3)} ${code.slice(3)}` : '••• •••'}
          </span>
          <small>{code ? `${remaining} s` : '…'}</small>
        </button>
      ) : (
        <>
          <button type="button" onClick={reveal}
            aria-label={failed ? `Réessayer d’afficher ${label}` : `Afficher ${label}`}
            title={failed ? 'Code indisponible. Réessayez ou vérifiez la clé 2FA.' : undefined}>
            {failed ? 'Réessayer' : 'Voir 2FA'}
          </button>
          <button type="button" onClick={copy} aria-label={`Copier ${label}`}>Copier</button>
        </>
      )}
    </span>
  )
}
