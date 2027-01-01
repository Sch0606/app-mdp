import { useEffect, useState } from 'react'
import { tauri } from '../lib/tauri.js'

// Le nom de la préférence reste indépendant de l’adresse e-mail.
export function useLocalProfile(unlocked, connected, local, revision) {
  const [profile, setProfile] = useState(null)
  const scope = unlocked && (connected || local) ? (connected ? 'cloud' : 'local') : null

  useEffect(() => {
    setProfile(null)
    if (!scope) return
    let active = true
    let retry
    let stopRefresh
    async function read() {
      let email = ''
      let reference = 'local'
      if (scope === 'cloud') {
        try {
          const result = await tauri.invoke('profil_local_cloud')
          if (!active) return
          const identity = result?.profil_local
          if (!identity?.reference) {
            setProfile({ scope, revision })
            return
          }
          reference = identity.reference
          email = identity.email
        } catch {
          if (active) {
            setProfile({ scope, revision })
            retry = setTimeout(read, 3000)
          }
          return
        }
      }

      const key = 'clave-profile-photo-' + reference
      let photo = ''
      try {
        const saved = localStorage.getItem(key)
        if (/^data:image\/(webp|png);base64,/.test(saved)) photo = saved
      } catch { /* La lecture du compte reste possible sans stockage local. */ }
      let sequence = 0
      let saving = false
      let lastRead = 0
      async function accountPhoto(value, restaurer) {
        const result = await tauri.invoke('actualiser_photo_cloud', { reference, photo: value, restaurer })
        if (typeof result?.profil?.photo !== 'string') throw new Error('Profil indisponible.')
        return result.profil.photo
      }
      function display(value) {
        try {
          if (value) localStorage.setItem(key, value)
          else localStorage.removeItem(key)
        } catch (reason) {
          // La copie locale d’une photo déjà enregistrée en ligne est facultative.
          if (scope === 'local') throw reason
        }
        photo = value
        lastRead = Date.now()
        setProfile(current => ({ ...current, photo, offline: false }))
      }
      async function restorePhoto(delay = 250) {
        if (!active || saving) return
        clearTimeout(retry)
        const id = ++sequence
        try {
          const value = await accountPhoto(photo, true)
          if (active && id === sequence) display(value)
        } catch {
          if (!active || id !== sequence) return
          if (delay <= 4000) retry = setTimeout(() => restorePhoto(delay * 2), delay)
          else setProfile(current => ({ ...current, offline: true }))
        }
      }
      async function savePhoto(value) {
        // Une sélection de fichier peut se terminer après un verrouillage ou
        // le changement de compte dans le navigateur.
        if (!active || saving) return
        if (scope === 'local') return display(value)
        saving = true
        sequence++
        clearTimeout(retry)
        try {
          const saved = await accountPhoto(value, false)
          if (active) display(saved)
        } catch {
          throw new Error('Impossible d’enregistrer la photo du compte. Vérifiez votre connexion et réessayez.')
        } finally {
          saving = false
        }
      }
      setProfile({ scope, revision, email, photo, savePhoto })
      if (scope === 'cloud') {
        const refresh = () => {
          if (Date.now() - lastRead >= 5000) restorePhoto()
        }
        window.addEventListener('focus', refresh)
        window.addEventListener('online', refresh)
        stopRefresh = () => {
          window.removeEventListener('focus', refresh)
          window.removeEventListener('online', refresh)
        }
        restorePhoto()
      }
    }
    read()
    return () => {
      active = false
      clearTimeout(retry)
      stopRefresh?.()
    }
  }, [scope, revision])

  return scope && profile?.scope === scope && profile.revision === revision ? profile : null
}
