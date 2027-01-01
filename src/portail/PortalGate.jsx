import { ArrowLeft } from '../components/ui/icons.js'
import { portal } from '../lib/cloudPortal.js'
import { PortalBrand } from './PortalBrand.jsx'
import { PortalCaptcha } from './PortalCaptcha.jsx'
import { PortalSafety } from './PortalSafety.jsx'

export function PortalGate({ onBack, busy, themeToggle, children }) {
  return (
    <main className="auth-shell portal-gate">
      <section className="auth-panel portal-form cloud-account">
        <header className="portal-gate-bar">
          <PortalBrand />
          {onBack && (
            <button className="text-button" type="button" disabled={busy} onClick={onBack}>
              <ArrowLeft size={17} /> {portal.standalone ? 'Terminer l’essai' : 'Revenir à Clave'}
            </button>
          )}
          {themeToggle}
        </header>
        {children}
        <PortalCaptcha />
      </section>
      <PortalSafety />
    </main>
  )
}
