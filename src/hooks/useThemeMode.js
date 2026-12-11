import { useSyncExternalStore } from 'react'

// Thème actif (« dark » ou « light »), lu sur <html data-theme> qu'App tient à jour.
// Les composants WebGL et border-beam en ont besoin : ils ne lisent pas les variables CSS.
function subscribe(onChange) {
  const observer = new MutationObserver(onChange)
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
  return () => observer.disconnect()
}

function read() {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'
}

export function useThemeMode() {
  return useSyncExternalStore(subscribe, read, () => 'dark')
}
