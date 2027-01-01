import { createRoot } from 'react-dom/client'
import { useEffect, useState } from 'react'
import '@fontsource/geist-sans/latin-400.css'
import '@fontsource/geist-sans/latin-500.css'
import '@fontsource/geist-sans/latin-600.css'
import '../style.css'
import '../ui.css'
import './portal.css'
import { CheckCircle2, Laptop, Moon, Sun } from '../components/ui/icons.js'
import { CloudAccount } from '../components/cloud/CloudAccount.jsx'
import { portal } from '../lib/cloudPortal.js'
import { PortalGate } from './PortalGate.jsx'

function Portal() {
  const [state, setState] = useState('loading')
  const [dark, setDark] = useState(true)
  const [message, setMessage] = useState('')

  useEffect(() => {
    const close = () => {
      portal.closeWeb()
      setState('expired')
    }
    portal.start(close).then(() => setState('ready')).catch(reason => {
      setMessage(typeof reason === 'string' ? reason : '')
      close()
    })
    setDark(document.documentElement.dataset.theme === 'dark')
    function restore(event) {
      if (portal.direct && event.persisted) location.reload()
    }
    window.addEventListener('pagehide', close)
    window.addEventListener('pageshow', restore)
    return () => {
      window.removeEventListener('pagehide', close)
      window.removeEventListener('pageshow', restore)
    }
  }, [])

  useEffect(() => {
    if (state !== 'ready') return
    if (portal.direct) return
    const timer = setTimeout(() => setState('expired'), 15 * 60_000)
    return () => clearTimeout(timer)
  }, [state])

  function toggle() {
    document.documentElement.dataset.theme = dark ? 'light' : 'dark'
    setDark(!dark)
  }

  async function back() {
    setState('leaving')
    try {
      await portal.back()
      setState('done')
    } catch {
      setState('expired')
    }
  }

  const themeToggle = (
    <button type="button" className="icon-button" aria-label={dark ? 'Mode clair' : 'Mode sombre'} onClick={toggle}>
      {dark ? <Sun /> : <Moon />}
    </button>
  )

  if (state === 'ready') return <CloudAccount onBack={portal.direct ? undefined : back} themeToggle={themeToggle} />
  if (portal.direct && state === 'expired') {
    return (
      <PortalGate themeToggle={themeToggle}>
        <div className="auth-heading" role="status"><h1>Session terminée</h1></div>
        <button className="primary-button" type="button" onClick={() => location.reload()}>Se reconnecter</button>
      </PortalGate>
    )
  }
  if (portal.standalone) {
    return (
      <PortalGate themeToggle={themeToggle}>
        <div className="auth-heading" role="status">
          <h1>{state === 'leaving' ? 'Fermeture de la session…' : state === 'done' ? 'Essai terminé' : 'Session expirée'}</h1>
          <span>Vous pouvez fermer cet onglet. Pour vous reconnecter, relancez <code>pnpm demo:connexion</code> ou ouvrez Clave.</span>
        </div>
      </PortalGate>
    )
  }
  return (
    <PortalGate themeToggle={themeToggle}>
      {state === 'loading' || state === 'leaving' ? <p role="status">{state === 'leaving' ? 'Retour à Clave…' : 'Connexion à l’application…'}</p> :
        <div className="auth-heading" role="status">
          <div className="portal-icon">{state === 'done' ? <CheckCircle2 size={22} /> : <Laptop size={22} />}</div>
          <h1>{state === 'done' ? 'Retour à Clave' : 'Ouvrez le portail depuis Clave'}</h1>
          <span>{state === 'done' ? 'Vous pouvez fermer cet onglet.' : message || 'Ce lien a expiré. La fermeture du portail ne déconnecte pas votre compte Cloud.'}</span>
          {state === 'expired' && (
            <ol className="portal-steps">
              <li>Ouvrez l’application <strong>Clave</strong> sur cet ordinateur.</li>
              <li>Dans le coffre ouvert, choisissez <strong>Mon profil › Compte</strong>, puis « Se connecter dans le navigateur » ou « Gérer mon compte ». Si vous créez votre coffre, cliquez sur <strong>Compte Cloud</strong>.</li>
              <li>Continuez dans le nouvel onglet.</li>
            </ol>
          )}
        </div>}
    </PortalGate>
  )
}

createRoot(document.getElementById('root')).render(<Portal />)
