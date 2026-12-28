import { motion, useReducedMotion } from 'motion/react'
import { softSpring } from '../../motion/presets.js'
import { WelcomeFrame } from './WelcomeFrame.jsx'
import { WelcomeVisual } from './WelcomeVisual.jsx'

const messages = [
  'Vos mots de passe sont chiffrés sur cet ordinateur.',
  'Vous retenez un seul mot de passe. Clave retient les autres.',
  'Commençons par le créer. Quelques réglages suivront.',
]

export function WelcomeIntro({ onStart, onSkip }) {
  const reduced = useReducedMotion()
  return (
    <WelcomeFrame onSkip={onSkip} onSubmit={onStart} footer={<button className="primary-button" id="welcome-next" type="submit">Commencer</button>}>
      <div className="welcome-body">
        <div className="welcome-copy">
          <div className="auth-heading"><h1>Bienvenue dans Clave</h1></div>
          <ul className="welcome-messages">
            {messages.map((message, position) => (
              <motion.li key={message} initial={reduced ? false : { opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ ...softSpring, delay: reduced ? 0 : 0.2 + position * 0.3 }}>{message}</motion.li>
            ))}
          </ul>
        </div>
        <WelcomeVisual step="intro" />
      </div>
    </WelcomeFrame>
  )
}
