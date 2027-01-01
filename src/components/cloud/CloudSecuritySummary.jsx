import { CheckCircle2, Envelope, KeyRound, Shield } from '../ui/icons.js'

export function CloudSecuritySummary({ email, devices, busy, onChange, onRetry }) {
  const enabled = devices?.length > 0
  const legacy = devices?.length > 1
  return (
    <div className="portal-security-list">
      <section className="portal-row" aria-labelledby="security-email">
        <span className="portal-icon"><Envelope size={20} /></span>
        <div>
          <h2 id="security-email">Adresse e-mail du compte</h2>
          <p><bdi>{email || (busy ? 'Chargement…' : 'Adresse indisponible')}</bdi></p>
        </div>
        {onChange && <button type="button" className="secondary-button" disabled={busy || !email}
          aria-describedby="security-email" onClick={() => onChange('address')}>Modifier</button>}
      </section>
      <section className="portal-row" aria-labelledby="security-password">
        <span className="portal-icon"><KeyRound size={20} /></span>
        <div>
          <h2 id="security-password">Mot de passe</h2>
          <p>Pour vous connecter à votre compte Cloud.</p>
        </div>
        {onChange && <button type="button" className="secondary-button" disabled={busy || !devices}
          aria-describedby="security-password" onClick={() => onChange('password')}>Modifier</button>}
      </section>
      <section className="portal-row" aria-labelledby="security-validation">
        <span className="portal-icon"><Shield size={20} /></span>
        <div>
          <h2 id="security-validation">Validation en deux étapes</h2>
          {devices ? (
            <div className="portal-factor" role="status">
              <span className="portal-state" data-warn={!enabled}>{enabled ? 'Activée' : 'Désactivée'}</span>
              {devices.length === 1 && <p><bdi>{devices[0].name}</bdi> <span className="portal-connected"><CheckCircle2 size={14} /> Connectée</span></p>}
              {devices.length === 1 && devices[0].name === 'Clave' && (
                <p>Pour changer d’application, utilisez le code du coffre actuel pour désactiver la validation, puis réactivez-la avec une application externe.</p>
              )}
              {!enabled && <p>Activez-la pour récupérer votre compte. Sans application, la synchronisation utilise un code par e-mail.</p>}
              {legacy && <p id="security-legacy">Gardez une seule application avant de désactiver la validation.</p>}
            </div>
          ) : <p role="status">{busy ? 'Vérification en cours…' : 'Statut indisponible'}</p>}
        </div>
        {devices && onChange && (
          <button type="button" className="secondary-button" disabled={busy || legacy}
            aria-describedby={legacy ? 'security-validation security-legacy' : 'security-validation'}
            onClick={() => onChange(enabled ? 'disable' : 'add')}>{enabled ? 'Désactiver' : 'Activer'}</button>
        )}
        {!devices && !busy && <button className="secondary-button" type="button" onClick={onRetry}>Réessayer</button>}
        {legacy && (
          <ul className="cloud-devices" aria-label="Applications vérifiées">
            {devices.map(device => (
              <li key={device.id}>
                <bdi>{device.name}</bdi>
                {onChange && <button className="text-button" type="button" disabled={busy}
                  aria-label={`Retirer ${device.name}`} onClick={() => onChange('remove', device)}>Retirer</button>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
