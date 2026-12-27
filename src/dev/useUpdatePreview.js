import { useEffect, useState } from 'react'

const version = '0.5.0 (démo)'
const notes = [
  '- Clave vous prévient quand une mise à jour est disponible.',
  '- Installez-la depuis le coffre ou choisissez de le faire plus tard.',
  '- Retrouvez les nouveautés dans Paramètres › À propos, même hors ligne.',
].join('\n')

// L’aperçu ne remplace que les propriétés de la notification, sans accès à
// l’installeur réel ni à la version mémorisée par l’application.
export function useUpdatePreview(updates) {
  const [mode, setMode] = useState(() => new URLSearchParams(location.search).get('demo'))

  useEffect(() => {
    if (!import.meta.hot || !window.__TAURI__) return
    import.meta.hot.on('clave:preview', setMode)
    import.meta.hot.send('clave:preview-ready')
    return () => import.meta.hot.off('clave:preview', setMode)
  }, [])

  useEffect(() => {
    if (mode !== 'installation') return
    const timer = setTimeout(() => setMode('nouveautes'), 800)
    return () => clearTimeout(timer)
  }, [mode])

  if (!['maj', 'installation', 'nouveautes'].includes(mode)) return updates
  return {
    showNotice: true,
    available: { version },
    release: { version, notes, unread: mode === 'nouveautes' },
    busy: mode === 'installation',
    installing: mode === 'installation',
    install: () => setMode('installation'),
    dismiss: () => setMode(null),
  }
}
