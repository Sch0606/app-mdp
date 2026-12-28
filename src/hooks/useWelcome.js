import { useCallback, useState } from 'react'
import { defaultChoices } from '../lib/welcome.js'
import { clearSetupPending, markSetupPending, setupPending } from '../lib/welcomeProgress.js'

// Parcours du premier lancement : accueil, mot de passe maître, kit de secours, réglages,
// récapitulatif. `stage` vaut 'intro', 'steps', 'recap' ou null. L’étape en cours reste ici
// pour reprendre au même endroit si le coffre se verrouille entre-temps.
export function useWelcome() {
  const [stage, setStage] = useState('intro')
  const [step, setStep] = useState(null)
  const [offersBiometry, setOffersBiometry] = useState(false)
  // Réglages déjà en place lors d’une reprise. Absents au premier lancement.
  const [baseline, setBaseline] = useState(null)
  const [choices, setChoices] = useState(defaultChoices)
  const [cloud, setCloud] = useState(false)
  const [pending, setPending] = useState(setupPending)

  const choose = useCallback((id, value) => setChoices(current => ({ ...current, [id]: value })), [])
  const start = useCallback(() => setStage('steps'), [])
  // Quitte l’écran sans effacer le repère : la configuration pourra être reprise.
  const leave = useCallback(() => setStage(null), [])
  const complete = useCallback((account) => {
    setCloud(account === 'cloud')
    setStage('recap')
  }, [])
  const applied = useCallback(() => {
    clearSetupPending()
    setPending(false)
  }, [])
  const begin = useCallback((biometry) => {
    setOffersBiometry(biometry)
    setStep(biometry ? 'biometry' : 'fill')
  }, [])
  // Un coffre vient d’être créé : la configuration est due, même si Clave est quitté avant la fin.
  const created = useCallback((biometry) => {
    markSetupPending()
    setPending(true)
    begin(biometry)
  }, [begin])
  const resume = useCallback((biometry, current) => {
    setBaseline(current)
    setChoices(current)
    begin(biometry)
    setStage('steps')
  }, [begin])
  const opened = useCallback(() => setCloud(false), [])
  return {
    stage, step, offersBiometry, choices, baseline, cloud, pending, active: stage === 'steps' || stage === 'recap',
    choose, start, leave, complete, applied, created, resume, opened, setStep,
  }
}
