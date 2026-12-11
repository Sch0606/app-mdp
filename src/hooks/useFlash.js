import { useCallback, useEffect, useRef, useState } from 'react'

// Retour visuel bref après une action (« Copié »). flash(clé) l'allume pour `duration` ms.
export function useFlash(duration = 1400) {
  const [active, setActive] = useState(null)
  const timer = useRef()
  useEffect(() => () => clearTimeout(timer.current), [])
  const flash = useCallback((key) => {
    clearTimeout(timer.current)
    setActive(key)
    timer.current = setTimeout(() => setActive(null), duration)
  }, [duration])
  return [active, flash]
}
