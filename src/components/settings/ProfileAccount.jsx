import { DeleteCloudAccount } from '../cloud/DeleteCloudAccount.jsx'
import { tauri } from '../../lib/tauri.js'
import { useState } from 'react'
import { profileCloudStatus } from '../../lib/cloudSyncStatus.js'
import { ExternalLink } from '../ui/icons.js'

export function ProfileAccount({ account, cloudSync }) {
  const [error, setError] = useState('')
  const cloud = profileCloudStatus(account, cloudSync)
  const address = account.connected
    ? account.profile?.email || (account.profile ? 'Adresse indisponible' : 'Chargement…')
    : !account.status || account.manage ? 'Adresse indisponible' : 'Aucun compte connecté'

  function openPortal() {
    setError('')
    account.open({ onError: setError })
  }

  return (
    <div className="profile-account">
      <div className="profile-address">
        <h3>Adresse e-mail</h3>
        <p>{address}</p>
      </div>
      <div className="profile-sync">
        <h3>Synchronisation du coffre</h3>
        <span className={`service-status${cloud.active ? ' ready' : ''}`} role="status">{cloud.label}</span>
        {cloud.notice && <p className="settings-copy">{cloud.notice}</p>}
      </div>
      {(account.manage || account.canSignIn) && (
        <button type="button" className="secondary-button" id="profile-portal" disabled={account.opening} onClick={openPortal}>
          {account.manage ? 'Gérer mon compte' : 'Se connecter dans le navigateur'} <ExternalLink size={16} />
        </button>
      )}
      {account.connected && <DeleteCloudAccount key={address} email={account.profile?.email}
        invoke={(command, args) => tauri.invoke(command, args)} disabled={account.opening} />}
      {error && <p className="settings-copy profile-error" role="alert">{error}</p>}
    </div>
  )
}
