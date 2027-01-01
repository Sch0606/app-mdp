import { useLayoutEffect, useRef } from 'react'
import { motion, useReducedMotion } from 'motion/react'
import { ArrowLeft, Category, Laptop, LogOut, RefreshCw, Shield, UserRound } from '../components/ui/icons.js'
import { spring } from '../motion/presets.js'
import { portal } from '../lib/cloudPortal.js'
import { PortalSafety } from './PortalSafety.jsx'
import { PortalCaptcha } from './PortalCaptcha.jsx'

const sections = [
  { id: 'account', label: 'Vue d’ensemble', short: 'Aperçu', Icon: Category },
  { id: 'devices', label: 'Appareils', Icon: Laptop },
  { id: 'security', label: 'Sécurité du compte', short: 'Sécurité', Icon: Shield },
  { id: 'sync', label: 'Synchronisation', short: 'Synchro', Icon: RefreshCw },
]
const headings = {
  account: ['Vue d’ensemble'],
  devices: ['Appareils', 'Les ordinateurs autorisés à synchroniser votre coffre.'],
  security: ['Sécurité'],
  sync: ['Synchronisation', 'Pour suspendre ou reprendre les échanges, ouvrez Paramètres › Synchronisation dans Clave.'],
}

export function PortalShell({ section, onSection, active, profile, photo, locked, signingOut, onSignOut, onBack, themeToggle, error, children, onRefresh, refreshing }) {
  const [title, description] = headings[section]
  const heading = useRef(null)
  const reduced = useReducedMotion()

  // Les raccourcis du bas de page disparaissent avec la vue d’ensemble.
  useLayoutEffect(() => {
    window.scrollTo(0, 0)
    heading.current.focus({ preventScroll: true })
  }, [section])

  return (
    <div className="settings-shell portal-shell">
      <aside className="portal-sidebar" aria-labelledby="portal-account-title">
        <div className="portal-menu">
          <div className="portal-identity">
            <span className="account-avatar" data-connected={active} aria-hidden="true">
              {photo ? <img src={photo} alt="" /> : profile ? profile[0].toUpperCase() : <UserRound size={20} />}
            </span>
            <strong id="portal-account-title">Mon compte</strong>
            {profile && (
              <dl>
                <dt className="sr-only">Adresse e-mail</dt>
                <dd><bdi>{profile}</bdi></dd>
              </dl>
            )}
          </div>
          {active && (
            <nav className="settings-nav portal-nav" aria-label="Sections du compte">
              {sections.map(({ id, label, short, Icon }) => {
                const selected = section === id
                return (
                  <button key={id} type="button" className={selected ? 'active' : undefined}
                    aria-label={label} aria-current={selected ? 'page' : undefined}
                    disabled={locked} onClick={() => onSection(id)}>
                    {selected && <motion.span className="settings-nav-indicator" aria-hidden="true"
                      layoutId={reduced ? undefined : 'portal-nav-indicator'} transition={spring} />}
                    <Icon size={17} />
                    <span className="portal-nav-label">{label}</span>
                    <span className="portal-nav-short">{short || label}</span>
                  </button>
                )
              })}
            </nav>
          )}
          <div className="portal-actions">
            {onBack && <button type="button" className="secondary-button" disabled={locked} onClick={onBack}>
              <ArrowLeft size={17} /> {portal.standalone ? 'Terminer l’essai' : 'Revenir à Clave'}
            </button>}
            {themeToggle}
          </div>
        </div>
        <button type="button" className="text-button portal-signout" disabled={locked} onClick={onSignOut}
          aria-label={signingOut || portal.direct ? undefined : 'Se déconnecter sur cet appareil'}>
          <LogOut size={17} />
          {signingOut ? 'Déconnexion…' : 'Se déconnecter'}
        </button>
      </aside>
      <main className="portal-main cloud-account">
        <header className="portal-heading">
          <h1 ref={heading} tabIndex={-1}>{title}</h1>
          {active && (section === 'sync' || section === 'account' || (portal.direct && section === 'security')) && (
            <button type="button" className="text-button" disabled={locked || refreshing} onClick={onRefresh}
              aria-label="Actualiser l’état du compte">
              <RefreshCw size={16} /><span>{refreshing ? 'Vérification…' : 'Actualiser'}</span>
            </button>
          )}
          {description && <p>{description}</p>}
        </header>
        {error && <p className="auth-error" role="alert">{error}</p>}
        {children}
        <PortalCaptcha />
        <PortalSafety />
      </main>
    </div>
  )
}
