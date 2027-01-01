import { motion, useReducedMotion } from 'motion/react'
import { useRef } from 'react'
import { spring } from '../../motion/presets.js'
import { ModalLayer } from '../overlays/ModalLayer.jsx'
import { Globe2, LockKeyhole, UserRound, X } from '../ui/icons.js'
import { ProfileAccount } from './ProfileAccount.jsx'
import { ProfilePhoto } from './ProfilePhoto.jsx'

const tabs = [
  { value: 'profile', label: 'Profil', Icon: UserRound },
  { value: 'account', label: 'Compte', Icon: Globe2 },
]

export function ProfileView({ tab, onTab, account, cloudSync, onLock }) {
  const reduced = useReducedMotion()
  const selectedTab = useRef(null)
  const close = () => onTab(null)

  function navigate(event) {
    const buttons = event.currentTarget.querySelectorAll('[role="tab"]')
    const current = Array.from(buttons).indexOf(event.target)
    const last = buttons.length - 1
    let next
    switch (event.key) {
      case 'ArrowUp':
      case 'ArrowLeft': next = current === 0 ? last : current - 1; break
      case 'ArrowDown':
      case 'ArrowRight': next = current === last ? 0 : current + 1; break
      case 'Home': next = 0; break
      case 'End': next = last; break
      default: return
    }
    event.preventDefault()
    buttons[next].focus()
    onTab(tabs[next].value)
  }

  return (
    <ModalLayer open={Boolean(tab)} id="profile-dialog" labelledBy="profile-title" initialFocusRef={selectedTab}
      layerClassName="profile-layer" contentClassName="profile-panel" onClose={close} closeOnBackdrop closeOnEscape>
      <aside className="profile-sidebar">
        <strong id="profile-title">Mon profil</strong>
        <div className="settings-nav profile-nav" role="tablist" aria-label="Profil et compte"
          aria-orientation="vertical" onKeyDown={navigate}>
          {tabs.map(({ value, label, Icon }) => {
            const active = tab === value
            return (
              <button key={value} type="button" role="tab" id={`profile-tab-${value}`} aria-controls="profile-content"
                ref={active ? selectedTab : null} aria-selected={active} tabIndex={active ? 0 : -1}
                className={active ? 'active' : undefined} onClick={() => onTab(value)}>
                {active && <motion.span className="settings-nav-indicator" aria-hidden="true"
                  layoutId={reduced ? undefined : 'profile-nav-indicator'} transition={spring} />}
                <Icon size={17} /><span>{label}</span>
              </button>
            )
          })}
        </div>
        <button type="button" className="text-button profile-lock" onClick={onLock}>
          <LockKeyhole size={16} /> Verrouiller
        </button>
      </aside>
      <div className="profile-body">
        <header className="profile-heading">
          <h2>{tab === 'profile' ? 'Photo de profil' : 'Compte Clave'}</h2>
          <button type="button" className="icon-button" aria-label="Retour au coffre" title="Fermer" onClick={close}><X size={18} /></button>
        </header>
        <section id="profile-content" className="profile-content" role="tabpanel" aria-labelledby={`profile-tab-${tab}`}>
          {tab === 'profile'
            ? <ProfilePhoto profile={account.profile} key={account.revision} />
            : <ProfileAccount account={account} cloudSync={cloudSync} />}
        </section>
      </div>
    </ModalLayer>
  )
}
