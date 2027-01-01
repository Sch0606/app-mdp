import { LockKeyhole } from '../components/ui/icons.js'

export function PortalSafety() {
  return (
    <p className="portal-safety">
      <LockKeyhole size={16} />
      <span><strong>Votre coffre reste privé.</strong> Ne saisissez jamais votre mot de passe maître sur le portail.</span>
    </p>
  )
}
