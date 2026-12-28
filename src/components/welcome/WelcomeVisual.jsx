import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { softSpring } from '../../motion/presets.js'
import { CheckCircle2, EyeOff, FileText, Globe2, KeyRound, Laptop, Lock, LockKeyhole, Moon, RefreshCw, ScanFace, ShieldCheck, Sun, UserRound } from '../ui/icons.js'

function Bars({ count = 3 }) {
  return Array.from({ length: count }, (_, index) => <i key={index} className="welcome-bar" />)
}

function MockWindow({ title, icon: Icon, children, className = '' }) {
  return (
    <div className={`welcome-window ${className}`.trim()}>
      <header><Icon size={13} /><span>{title}</span></header>
      <div>{children}</div>
    </div>
  )
}

function IntroVisual({ reduced }) {
  const chips = [[KeyRound, 'Mots de passe'], [ShieldCheck, 'Codes à usage unique'], [Lock, 'Notes privées']]
  return (
    <div className="welcome-intro-art">
      <motion.img src="/clave.svg" alt="" animate={reduced ? undefined : { y: [0, -8, 0] }} transition={{ duration: 5, repeat: Infinity, ease: 'easeInOut' }} />
      {chips.map(([Icon, label], index) => (
        <motion.span key={label} className="welcome-chip" initial={reduced ? false : { opacity: 0, scale: 0.8 }} animate={{ opacity: 1, scale: 1 }} transition={{ ...softSpring, delay: reduced ? 0 : 0.35 + index * 0.18 }}>
          <Icon size={14} /> {label}
        </motion.span>
      ))}
    </div>
  )
}

function PasswordVisual({ ready, pop }) {
  const Icon = ready ? LockKeyhole : KeyRound
  return (
    <MockWindow title="Clave" icon={LockKeyhole}>
      <motion.span key={String(ready)} className="welcome-scan" {...pop}><Icon size={52} /></motion.span>
      <span className="welcome-field">{ready ? <><CheckCircle2 size={14} />Prêt à chiffrer</> : <><KeyRound size={14} />Une seule clé pour tout</>}</span>
    </MockWindow>
  )
}

function KitVisual({ ready, pop }) {
  return (
    <MockWindow title="Kit de secours" icon={FileText}>
      <span className="welcome-scan"><FileText size={52} /></span>
      <Bars count={2} />
      <AnimatePresence>
        {ready && <motion.span key="saved" className="welcome-chip welcome-chip-corner" {...pop}><CheckCircle2 size={14} /> En lieu sûr</motion.span>}
      </AnimatePresence>
    </MockWindow>
  )
}

function BiometryVisual({ quick, pop }) {
  const Icon = quick ? ScanFace : KeyRound
  return (
    <MockWindow title="Clave" icon={LockKeyhole}>
      <motion.span key={String(quick)} className="welcome-scan" {...pop}><Icon size={52} /></motion.span>
      <span className="welcome-field">{quick ? <><CheckCircle2 size={14} />Identité confirmée</> : <><KeyRound size={14} />••••••••••••</>}</span>
    </MockWindow>
  )
}

function FillVisual({ choices, pop }) {
  const active = choices.desktop || choices.extension
  // Sans choix, les champs restent vides : l’image montre l’effet de la case cochée.
  return (
    <MockWindow title={choices.extension && !choices.desktop ? 'Navigateur' : 'Application'} icon={choices.extension && !choices.desktop ? Globe2 : Laptop}>
      <span className="welcome-field"><UserRound size={14} />{active ? 'camille@exemple.fr' : 'Identifiant'}</span>
      <span className="welcome-field"><KeyRound size={14} />{active ? '••••••••••••' : 'Mot de passe'}</span>
      <AnimatePresence>
        {active && <motion.span key="hint" className="welcome-suggestion" {...pop}><img src="/clave.svg" alt="" /><span><strong>Rempli par Clave</strong><small>Compte de démonstration</small></span><CheckCircle2 size={16} /></motion.span>}
      </AnimatePresence>
    </MockWindow>
  )
}

function ProtectionVisual({ choices, pop }) {
  return (
    <MockWindow title="Clave" icon={LockKeyhole} className={choices.screenProtection ? 'is-hidden' : ''}>
      <Bars count={5} />
      <AnimatePresence>
        {choices.systemLock && <motion.span key="lock" className="welcome-emblem" {...pop}><LockKeyhole size={30} /></motion.span>}
        {choices.screenProtection && <motion.span key="hidden" className="welcome-chip welcome-chip-corner" {...pop}><EyeOff size={14} /> Masqué à l’écran partagé</motion.span>}
      </AnimatePresence>
    </MockWindow>
  )
}

function ThemeVisual({ theme }) {
  return (
    <MockWindow title="Votre coffre" icon={LockKeyhole}>
      <span className="welcome-emblem-row">
        {theme !== 'dark' && <Sun size={34} />}
        {theme !== 'light' && <Moon size={34} />}
      </span>
      <Bars />
    </MockWindow>
  )
}

function AccountVisual({ account, pop }) {
  const cloud = account === 'cloud'
  return (
    <div className="welcome-devices">
      <span className="welcome-device"><Laptop size={44} /></span>
      <AnimatePresence initial={false}>
        {cloud && <motion.span key="link" className="welcome-link" {...pop}><RefreshCw size={16} /></motion.span>}
        {cloud && <motion.span key="second" className="welcome-device" {...pop}><Laptop size={44} /></motion.span>}
      </AnimatePresence>
      <span className="welcome-chip">{cloud ? <><ShieldCheck size={14} /> Chiffré avant l’envoi</> : <><Lock size={14} /> Sur cet ordinateur uniquement</>}</span>
    </div>
  )
}

const visuals = { intro: IntroVisual, password: PasswordVisual, kit: KitVisual, biometry: BiometryVisual, fill: FillVisual, protection: ProtectionVisual, theme: ThemeVisual, account: AccountVisual }

// Illustration de l’étape : elle réagit aux choix. Purement décorative.
export function WelcomeVisual({ step, ...props }) {
  const reduced = useReducedMotion()
  const pop = reduced
    ? { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 }, transition: { duration: 0.01 } }
    : { initial: { opacity: 0, scale: 0.85 }, animate: { opacity: 1, scale: 1 }, exit: { opacity: 0, scale: 0.9 }, transition: softSpring }
  const Visual = visuals[step]
  return <div className="welcome-visual" aria-hidden="true"><Visual reduced={reduced} pop={pop} {...props} /></div>
}
