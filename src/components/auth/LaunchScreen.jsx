import { motion, useReducedMotion } from 'motion/react'
import { ShieldCheck } from '../ui/icons.js'
import { motionProps } from '../../motion/presets.js'
import { DecryptedText, ShinyText } from '../ui/index.js'

export function LaunchScreen() {
  const reduced = useReducedMotion()

  return (
    <motion.section
      id="launch-screen"
      className="launch-screen"
      role="status"
      aria-label="Ouverture de Clave"
      {...motionProps(reduced)}
    >
      <div className="launch-emblem" aria-hidden="true">
        <ShieldCheck size={28} strokeWidth={1.8} />
      </div>
      <strong>
        {reduced ? 'Clave' : <DecryptedText text="Clave" animateOn="view" sequential speed={45} useOriginalCharsOnly={false} encryptedClassName="launch-cipher" />}
      </strong>
      <span>
        {reduced ? 'Ouverture du coffre chiffré' : <ShinyText text="Ouverture du coffre chiffré" color="var(--text-2)" shineColor="var(--text)" speed={1.6} />}
      </span>
      <div className="launch-track" aria-hidden="true">
        <motion.span
          initial={{ scaleX: 0 }}
          animate={{ scaleX: 1 }}
          transition={reduced ? { duration: 0.01 } : { duration: 0.55, ease: [0.22, 1, 0.36, 1] }}
        />
      </div>
    </motion.section>
  )
}
