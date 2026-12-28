import { useId } from 'react'

// Carte à cocher : la carte entière est cliquable, la case reste native (clavier, lecteur d’écran).
export function ChoiceCard({ icon: Icon, title, badge, text, type = 'checkbox', name, id, checked, onChange }) {
  const uid = useId()
  return (
    <label className="welcome-choice">
      <span className="settings-icon"><Icon size={19} /></span>
      <span className="welcome-choice-copy">
        <strong><span id={`${uid}-title`}>{title}</span>{badge && <span className="beta-badge">{badge}</span>}</strong>
        <small id={`${uid}-text`}>{text}</small>
      </span>
      <input id={id} type={type} name={name} checked={checked} aria-labelledby={`${uid}-title`} aria-describedby={`${uid}-text`} onChange={event => onChange(event.target.checked)} />
    </label>
  )
}
