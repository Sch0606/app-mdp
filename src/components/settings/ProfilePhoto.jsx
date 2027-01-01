import { useRef, useState } from 'react'
import { prepareProfilePhoto } from '../../lib/profilePhoto.js'
import { Trash2, Upload, UserRound } from '../ui/icons.js'

export function ProfilePhoto({ profile }) {
  const picker = useRef(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function changePhoto(file) {
    if (!profile?.savePhoto || busy) return
    setError('')
    setBusy(true)
    try {
      const photo = file ? await prepareProfilePhoto(file) : ''
      await profile.savePhoto(photo)
    } catch (reason) {
      setError(reason instanceof DOMException ? 'Impossible d’enregistrer la photo sur cet appareil.' : reason.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="profile-photo">
      <span className="account-avatar">
        {profile?.photo ? <img src={profile.photo} alt="Photo de profil" /> : <UserRound size={52} />}
      </span>
      <div className="profile-photo-details">
        <p className="settings-copy">
          {profile?.scope === 'cloud' ? 'Votre photo suit votre compte sur tous vos appareils.' : 'Votre photo reste sur cet appareil.'}
          <br />JPG, PNG ou WebP, jusqu’à 5 Mo.
        </p>
        {profile?.offline && <p className="settings-copy" role="status">La photo du compte n’a pas pu être actualisée.</p>}
        <input hidden ref={picker} type="file" accept="image/jpeg,image/png,image/webp" aria-label="Photo de profil"
          onChange={event => {
            const file = event.target.files[0]
            event.target.value = ''
            if (file) changePhoto(file)
          }} />
        <div className="settings-actions">
          <button type="button" className="primary-button" disabled={!profile?.savePhoto || busy} onClick={() => picker.current.click()}>
            <Upload size={16} /> {busy ? 'En cours…' : profile?.photo ? 'Changer la photo' : 'Choisir une photo'}
          </button>
          {profile?.photo && (
            <button type="button" className="text-button" disabled={busy} onClick={() => changePhoto(null)}>
              <Trash2 size={16} /> Retirer la photo
            </button>
          )}
        </div>
        {!profile?.savePhoto && <p className="settings-copy" role="status">La photo sera modifiable dès que le profil sera disponible.</p>}
        {error && <p className="settings-copy profile-error" role="alert">{error}</p>}
      </div>
    </div>
  )
}
