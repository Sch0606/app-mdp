import React from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource/geist-sans/400.css'
import '@fontsource/geist-sans/500.css'
import '@fontsource/geist-sans/600.css'
import '@fontsource/geist-sans/700.css'
import './style.css'
import './ui.css'
import { App } from './App.jsx'
import { DesktopAutofillPopup } from './components/autofill/DesktopAutofillPopup.jsx'

async function start() {
  if (import.meta.env.DEV && !window.__TAURI__) {
    const demo = new URLSearchParams(location.search).get('demo')
    if (demo !== null) {
      const { installDemoTauri } = await import('./dev/demoTauri.js')
      installDemoTauri({ fresh: demo === 'nouveau', locked: demo === 'locked', sync: demo === 'sync', linked: demo === 'sync-bouton' })
    }
  }
  // La fenêtre de suggestions du remplissage des applications partage le même point d’entrée.
  const isAutofillPopup = new URLSearchParams(location.search).get('fenetre') === 'remplissage'
  createRoot(document.getElementById('root')).render(
    <React.StrictMode>
      {isAutofillPopup ? <DesktopAutofillPopup /> : <App />}
    </React.StrictMode>,
  )
}

start()
