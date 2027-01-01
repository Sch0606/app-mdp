import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { motion, useReducedMotion } from 'motion/react'

const positions = [0, 1, 2, 3, 4, 5]
const reveal = { duration: 0.14, ease: [0.22, 1, 0.36, 1] }
const blink = { duration: 1, ease: 'linear', times: [0, 0.55, 0.56, 1], repeat: Infinity }

export function CloudCode({
  devices = [], busy, label = 'Code de l’application à 6 chiffres', focus = true,
  id = 'cloud-verification-code', describedBy, onEdit, autoSubmit = false,
}) {
  const input = useRef(null)
  const reduced = useReducedMotion()
  const [digits, setDigits] = useState('')
  const [focused, setFocused] = useState(false)
  const [[start, end], setSelection] = useState([0, 0])

  useEffect(() => {
    if (!autoSubmit || busy || digits.length !== positions.length) return
    const field = input.current
    // Laisser apparaître le dernier chiffre. Une correction, un envoi manuel
    // ou un changement d’étape annule la vérification en attente.
    const timer = setTimeout(() => {
      if (field.isConnected && !field.disabled && field.value === digits) field.form?.requestSubmit()
    }, reveal.duration * 1000)
    return () => clearTimeout(timer)
  }, [autoSubmit, busy, digits])

  // Les formulaires effacent directement le champ natif après l’envoi ou le renvoi.
  useLayoutEffect(() => {
    if (digits && !input.current.value) {
      setDigits('')
      setSelection([0, 0])
    }
  }, [busy, digits])

  // Après un refus, rétablir le curseur sans déplacer le focus si l’utilisateur
  // a déjà choisi un autre contrôle pendant la vérification.
  useLayoutEffect(() => {
    if (focus && !busy && document.activeElement === document.body) input.current.focus()
  }, [busy, focus])

  function readSelection(field) {
    setSelection([field.selectionStart, field.selectionEnd])
  }

  function edit({ currentTarget: field, nativeEvent }) {
    // Accepter « 012 345 » sans jamais tronquer une valeur collée trop longue.
    if (/^[0-9]{3} [0-9]{3}$/.test(field.value)) field.value = field.value.replace(' ', '')
    if (!/^[0-9]{0,6}$/.test(field.value)) {
      if (nativeEvent.inputType === 'insertText' && nativeEvent.data?.length === 1) {
        field.value = digits
        field.setSelectionRange(start, end)
        return
      }
      field.value = ''
    }
    setDigits(field.value)
    readSelection(field)
    onEdit?.()
  }

  function selectDigit(event) {
    if (event.detail !== 1) return
    const field = event.currentTarget
    const { left, width } = field.getBoundingClientRect()
    const index = Math.max(0, Math.floor((event.clientX - left) * positions.length / width))
    field.setSelectionRange(index, index + 1)
    readSelection(field)
  }

  return (
    <>
      {devices.length === 1 && <input type="hidden" name="facteur" value={devices[0].id} />}
      {devices.length > 1 && (
        <fieldset className="cloud-devices" disabled={busy}>
          <legend>Application de vérification</legend>
          {devices.map(({ id, name }, index) => (
            <label key={id}>
              <input type="radio" name="facteur" value={id} defaultChecked={index === 0} />
              <bdi>{name}</bdi>
            </label>
          ))}
        </fieldset>
      )}
      <label htmlFor={id} className="cloud-code-label" aria-live={autoSubmit ? 'polite' : undefined}>
        {autoSubmit && busy ? 'Veuillez patienter…' : label}
        {!autoSubmit && devices.length === 1 && <bdi>{devices[0].name}</bdi>}
      </label>
      <div className="cloud-code">
        <input ref={input} id={id} name="code" type="text" inputMode="numeric" dir="ltr"
          autoComplete="one-time-code" pattern="[0-9]{6}" required spellCheck="false"
          disabled={busy} autoFocus={focus} aria-describedby={describedBy}
          onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
          onChange={edit} onSelect={event => readSelection(event.currentTarget)} onClick={selectDigit}
          onKeyDown={event => {
            if (event.metaKey || event.ctrlKey || event.altKey || !/^[0-9]$/.test(event.key)) return
            // Une fois les six cases remplies, les flèches permettent de remplacer un chiffre.
            if (digits.length === positions.length && start === end && start < positions.length) {
              event.currentTarget.setSelectionRange(start, start + 1)
            }
          }}
          onPaste={event => {
            if (/^[0-9]{3} ?[0-9]{3}$/.test(event.clipboardData.getData('text'))) event.currentTarget.select()
          }} />
        <div className="cloud-code-cells" aria-hidden="true">
          {positions.map(index => {
            const digit = digits[index]
            const active = focused && (start === end ? index === start : index >= start && index < end)
            return (
              <span className="cloud-code-cell" key={index} data-active={active}>
                {digit && <motion.span key={digit}
                  initial={reduced ? false : { opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }} transition={reveal}>
                  {digit}
                </motion.span>}
                {active && !digit && <motion.span className="cloud-code-caret"
                  animate={reduced ? undefined : { opacity: [1, 1, 0, 0] }} transition={blink} />}
              </span>
            )
          })}
        </div>
      </div>
    </>
  )
}
