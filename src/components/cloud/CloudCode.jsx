import { KeyRound } from '../ui/icons.js'

export function CloudCode({ devices = [], busy, label = 'Code de l’application à 6 chiffres', focus = true }) {
  return (
    <>
      {devices.length > 0 && (
        <fieldset className="cloud-devices" disabled={busy}>
          <legend>Appareil de vérification</legend>
          {devices.map(({ id, name }, index) => (
            <label key={id}>
              <input type="radio" name="facteur" value={id} defaultChecked={index === 0} />
              <bdi>{name}</bdi>
            </label>
          ))}
        </fieldset>
      )}
      <label htmlFor="cloud-verification-code">{label}</label>
      <div className="input-with-action">
        <KeyRound size={18} aria-hidden="true" />
        <input id="cloud-verification-code" name="code" type="text" className="cloud-code"
          inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" required
          disabled={busy} autoFocus={focus} onChange={({ currentTarget: field }) => {
            if (/^[0-9]{3} [0-9]{3}$/.test(field.value)) field.value = field.value.replace(' ', '')
          }} />
      </div>
    </>
  )
}
