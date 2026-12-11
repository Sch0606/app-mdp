import React from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource/geist-sans/400.css'
import '@fontsource/geist-sans/500.css'
import '@fontsource/geist-sans/600.css'
import '@fontsource/geist-sans/700.css'
import './style.css'
import './ui.css'
import { App } from './App.jsx'

async function start() {
  if (import.meta.env.DEV && !window.__TAURI__) {
    const demo = new URLSearchParams(location.search).get('demo')
    if (demo !== null) {
      const { installDemoTauri } = await import('./dev/demoTauri.js')
      installDemoTauri({ locked: demo === 'locked' })
    }
  }
  createRoot(document.getElementById('root')).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  )
}

start()
