import { motion, useReducedMotion } from 'motion/react'
import { useEffect, useRef, useState } from 'react'
import { motionProps } from '../../motion/presets.js'
import { biometryMethodTitle } from '../../lib/biometry.js'
import { isMac } from '../../lib/hotkeys.js'
import { tauri } from '../../lib/tauri.js'
import { ArrowLeft, Clock3, EyeOff, Fingerprint, Globe2, KeyRound, Laptop, LifeBuoy, LockKeyhole, Moon, Sun, UserRound } from '../ui/icons.js'
import { ChoiceCard } from './ChoiceCard.jsx'
import { WelcomeExtension } from './WelcomeExtension.jsx'
import { WelcomeFrame } from './WelcomeFrame.jsx'
import { WelcomeVisual } from './WelcomeVisual.jsx'

const steps = [
  { id: 'biometry', title: 'Comment ouvrir votre coffre ?', text: 'Votre mot de passe maître fonctionnera toujours. Ne l’oubliez pas.' },
  { id: 'fill', title: 'Où remplir vos identifiants ?', text: 'Cochez ce qui vous sert. Rien n’est rempli sans votre accord.' },
  { id: 'extension' },
  { id: 'protection', title: 'Comment protéger votre coffre ?', text: 'Nous vous conseillons de garder ces deux protections.' },
  { id: 'theme', title: 'Quel affichage préférez-vous ?', text: 'L’aperçu change tout de suite.' },
  { id: 'account', title: 'Où garder vos accès ?', text: 'Vous pourrez changer d’avis plus tard.' },
]

function biometryText(type) {
  if (/touch.?id/i.test(type)) return 'Votre empreinte, ou le mot de passe du Mac en secours.'
  if (/mac.?password/i.test(type)) return 'Le mot de passe de votre session, sans retaper celui de Clave.'
  return 'Votre visage, votre empreinte ou votre code PIN.'
}

export function WelcomeSteps({ offset, needsSecrets, needsKit, step, offersBiometry, biometry, biometryState, choices, theme, onStep, onBiometry, onDeclineBiometry, onAction, onChoose, onTheme, onSkip, onComplete }) {
  const reduced = useReducedMotion()
  const [quick, setQuick] = useState(true)
  const [account, setAccount] = useState('local')
  const [connected, setConnected] = useState(false)
  const heading = useRef(null)
  const { busy, error } = biometryState

  // Compte déjà connecté depuis l’écran de création : inutile de reposer la question.
  useEffect(() => {
    let active = true
    tauri.invoke('statut_cloud').then(status => {
      if (active) setConnected(typeof status === 'string' && status.startsWith('connecte'))
    }).catch(() => {})
    return () => { active = false }
  }, [])

  // Annonce chaque étape aux lecteurs d’écran.
  useEffect(() => { heading.current?.focus({ preventScroll: true }) }, [step])

  const visible = steps.filter(({ id }) => (id !== 'biometry' || offersBiometry) && (id !== 'extension' || choices.extension) && (id !== 'account' || !connected || step === 'account'))
  const index = visible.findIndex(({ id }) => id === step)
  const { id, title, text } = visible[index]
  const position = offset + index + 1
  const total = offset + visible.length
  const last = index === visible.length - 1
  // La biométrie se décide une fois : les secrets de la création sont effacés ensuite.
  const previous = index > 0 && visible[index - 1].id !== 'biometry' ? visible[index - 1].id : null

  function submit(form) {
    if (id === 'biometry') {
      if (!quick) onDeclineBiometry()
      else if (needsSecrets) {
        const { master, kit } = form.elements
        const secrets = { password: master.value, cleRecuperation: kit?.value || '' }
        master.value = ''
        if (kit) kit.value = ''
        onBiometry(secrets)
      } else onBiometry()
    } else if (last) onComplete(id === 'account' ? account : 'local')
    else onStep(visible[index + 1].id)
  }

  if (id === 'extension') {
    return <WelcomeExtension position={position} total={total} onAction={onAction} onBack={() => onStep(previous)} onNext={() => onStep(visible[index + 1].id)} onSkip={onSkip} />
  }

  const label = id === 'biometry' ? busy ? 'Activation…' : quick ? 'Activer et continuer' : 'Continuer'
    : !last ? 'Continuer' : id === 'account' && account === 'cloud' ? 'Continuer avec un compte' : 'Terminer'

  return (
    <WelcomeFrame busy={busy} progress={{ value: position, total }} onSkip={onSkip} onSubmit={submit} footer={<>
      {previous && <button className="secondary-button" type="button" onClick={() => onStep(previous)}><ArrowLeft size={16} /> Retour</button>}
      <button className="primary-button" id="welcome-next" type="submit" disabled={busy}>{label}</button>
    </>}>
      <motion.div key={id} className="welcome-body" {...motionProps(reduced)}>
        <div className="welcome-copy">
          <div className="auth-heading">
            <p>Étape {position} sur {total}</p>
            <h1 ref={heading} tabIndex={-1}>{title}</h1>
            <span>{text}</span>
          </div>

          {id === 'biometry' && (
            <fieldset className="welcome-choices" aria-label={title} disabled={busy}>
              <ChoiceCard type="radio" name="welcome-biometry" icon={Fingerprint} title={biometryMethodTitle(biometry.biometryType)} text={biometryText(biometry.biometryType)} checked={quick} onChange={() => setQuick(true)} />
              <ChoiceCard type="radio" name="welcome-biometry" icon={KeyRound} title="Mot de passe maître uniquement" text="Vous le saisirez à chaque ouverture." checked={!quick} onChange={() => setQuick(false)} />
              {quick && needsSecrets && (
                <div className="welcome-secrets">
                  <div className="auth-form"><label htmlFor="welcome-master">Mot de passe maître</label>
                  <div className="input-with-action"><KeyRound size={18} aria-hidden="true" /><input id="welcome-master" name="master" type="password" autoComplete="current-password" required /></div></div>
                  {needsKit && <div className="auth-form">
                    <label htmlFor="welcome-kit">Clé du kit de secours</label>
                    <div className="input-with-action"><LifeBuoy size={18} aria-hidden="true" /><input id="welcome-kit" name="kit" type="password" autoComplete="off" required /></div>
                  </div>}
                </div>
              )}
              {error && <p className="auth-error" role="alert">{error}</p>}
            </fieldset>
          )}

          {id === 'fill' && (
            <div className="welcome-choices" role="group" aria-label={title}>
              <ChoiceCard id="welcome-desktop" icon={Laptop} title="Applications de bureau" badge="BETA" text="Clave propose vos comptes dans les fenêtres de connexion." checked={choices.desktop} onChange={value => onChoose('desktop', value)} />
              <ChoiceCard id="welcome-extension" icon={Globe2} title="Sites web" text="Avec l’extension pour Chrome ou Edge. Clave vous guide pour l’installer juste après." checked={choices.extension} onChange={value => onChoose('extension', value)} />
            </div>
          )}

          {id === 'protection' && (
            <div className="welcome-choices" role="group" aria-label={title}>
              <ChoiceCard id="welcome-system-lock" icon={LockKeyhole} title="Verrouiller avec l’ordinateur" text={`Le coffre se ferme quand ${isMac ? 'le Mac' : 'Windows'} se verrouille ou se met en veille.`} checked={choices.systemLock} onChange={value => onChoose('systemLock', value)} />
              <ChoiceCard id="welcome-screen" icon={EyeOff} title="Cacher Clave sur les captures d’écran" text="La fenêtre reste noire dans Teams, Discord ou Zoom." checked={choices.screenProtection} onChange={value => onChoose('screenProtection', value)} />
            </div>
          )}

          {id === 'theme' && (
            <div className="welcome-choices" role="radiogroup" aria-label={title}>
              <ChoiceCard type="radio" name="welcome-theme" icon={Moon} title="Sombre" text="Plus reposant le soir." checked={theme === 'dark'} onChange={() => onTheme('dark')} />
              <ChoiceCard type="radio" name="welcome-theme" icon={Sun} title="Clair" text="Plus lisible en plein jour." checked={theme === 'light'} onChange={() => onTheme('light')} />
              <ChoiceCard type="radio" name="welcome-theme" icon={Clock3} title="Automatique" text="Clair le jour, sombre de 19 h à 7 h." checked={theme === 'auto'} onChange={() => onTheme('auto')} />
            </div>
          )}

          {id === 'account' && (
            <div className="welcome-choices" role="radiogroup" aria-label={title}>
              <ChoiceCard type="radio" name="welcome-account" icon={LockKeyhole} title="Sur cet ordinateur" text="Sans compte ni connexion." checked={account === 'local'} onChange={() => setAccount('local')} />
              <ChoiceCard type="radio" name="welcome-account" icon={UserRound} title="Avec un compte Clave" text="Connectez-vous dans votre navigateur pour synchroniser vos ordinateurs. Rouvrez ensuite Clave avec votre mot de passe maître." checked={account === 'cloud'} onChange={() => setAccount('cloud')} />
            </div>
          )}
        </div>
        <WelcomeVisual step={id} quick={quick} choices={choices} theme={theme} account={account} />
      </motion.div>
    </WelcomeFrame>
  )
}
