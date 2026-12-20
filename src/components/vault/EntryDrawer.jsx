import { useSecretField } from '../../hooks/useSecretField.js'
import { motion, useReducedMotion } from 'motion/react'
import { Eye, EyeOff, Hash, KeyRound, Sparkles, X } from '../ui/icons.js'
import { useEffect, useRef, useState } from 'react'
import { embeddedIcon, normalizeSiteUrl, normalizeTags, normalizeTotpSecret, siteIconFallback } from '../../lib/security.js'
import { resolveSiteIcon } from '../../lib/siteIcon.js'
import { Slider, Switch } from '../ui/index.js'
import { TagChip } from './TagChip.jsx'

const blankEntry = { plateforme: '', email: '', mdp: '', site: '', notes: '', totp_secret: '', icon_url: '', tags: [] }
const defaultGenerator = { length: 20, numbers: true, symbols: true, readable: false }
const GENERATOR_MIN = 8
const GENERATOR_MAX = 64
const GENERATOR_PRESETS = [12, 16, 20, 32]
function lengthToneFor(length) {
  if (length < 12) return { level: 'weak', label: 'Court' }
  if (length < 16) return { level: 'medium', label: 'Correct' }
  if (length < 24) return { level: 'strong', label: 'Robuste' }
  return { level: 'excellent', label: 'Très robuste' }
}
const generatorToggles = [
  { key: 'numbers', id: 'generator-numbers', label: 'Chiffres', hint: '0–9' },
  { key: 'symbols', id: 'generator-symbols', label: 'Symboles', hint: '!@#$' },
  { key: 'readable', id: 'generator-readable', label: 'Facile à lire', hint: 'Sans 0/O, 1/l' },
]
const pendingStrength = { level: 'medium', label: 'Analyse', score: 0, suggestions: [] }

export function EntryDrawer({ indicator, open, generateOnOpen, entry, knownTags = [], onClose, onSave, onGenerate }) {
  const reduced = useReducedMotion()
  const [form, setForm] = useState(blankEntry)
  const [showDraft, setVisible] = useState(false)
  const [saving, setSaving] = useState(false)
  const [generator, setGenerator] = useState(defaultGenerator)
  const [iconPreview, setIconPreview] = useState(siteIconFallback('', ''))
  const [draftStrength, setStrength] = useState(pendingStrength)
  const [tagDraft, setTagDraft] = useState('')
  const [iconLoading, setIconLoading] = useState(false)
  const iconRequest = useRef(0)
  const password = useSecretField('consulter_mot_de_passe', entry)
  const notes = useSecretField('consulter_notes', entry)
  const seed = useSecretField('consulter_cle_totp', entry)
  const changed = useRef(new Set())
  const untouched = field => Boolean(entry?.reference) && !changed.current.has(field)
  const storedPassword = untouched('mdp') && entry.has_password
  const visible = storedPassword ? password.value !== null : showDraft
  const strength = storedPassword ? (indicator || pendingStrength) : draftStrength
  const generated = useRef(false)

  useEffect(() => {
    changed.current.clear()
    setForm(entry ? { ...blankEntry, ...entry, tags: entry.tags || [] } : blankEntry)
    generated.current = false
    if (generateOnOpen && open) generate()
    setVisible(false)
    setTagDraft('')
  }, [entry, open, generateOnOpen])

  useEffect(() => {
    // La première frappe après révélation ne prolonge pas les 30 secondes.
    if (!visible) return
    const hide = () => setVisible(false)
    const timer = setTimeout(hide, 30_000)
    window.addEventListener('blur', hide)
    window.addEventListener('pagehide', hide)
    document.addEventListener('visibilitychange', hide)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('blur', hide)
      window.removeEventListener('pagehide', hide)
      document.removeEventListener('visibilitychange', hide)
    }
  }, [visible])

  useEffect(() => {
    setIconPreview(embeddedIcon(form.icon_url)
      ? { iconUrl: form.icon_url, source: 'stored', fallbackLabel: siteIconFallback(form.site, form.plateforme).fallbackLabel }
      : siteIconFallback(form.site, form.plateforme))
  }, [form.icon_url, form.plateforme, form.site])

  useEffect(() => {
    const normalizedSite = normalizeSiteUrl(form.site)
    const requestId = iconRequest.current + 1
    iconRequest.current = requestId
    if (!open) return undefined
    if (!normalizedSite) {
      setIconLoading(false)
      if (!form.site.trim()) update('icon_url', '')
      return undefined
    }
    // L’icône enregistrée reste valable tant que le site n’a pas changé.
    if (embeddedIcon(entry?.icon_url) && normalizeSiteUrl(entry.site) === normalizedSite) {
      setIconLoading(false)
      return undefined
    }
    setIconLoading(true)
    const timer = setTimeout(async () => {
      try {
        const icon = await resolveSiteIcon(normalizedSite)
        if (iconRequest.current === requestId) update('icon_url', icon)
      } catch (_) {
        if (iconRequest.current === requestId) update('icon_url', '')
      } finally {
        if (iconRequest.current === requestId) setIconLoading(false)
      }
    }, 450)
    return () => clearTimeout(timer)
  }, [form.site, open])

  function onIconError() {
    update('icon_url', '')
    setIconPreview(siteIconFallback(form.site, form.plateforme))
  }

  function update(field, value, fromGenerator = false) {
    changed.current.add(field)
    if (field === 'mdp') {
      // La première frappe prend le relais de la lecture sans remasquer le brouillon.
      if (storedPassword && visible && !fromGenerator) setVisible(true)
      generated.current = fromGenerator
      password.hide()
    }
    if (field === 'notes') notes.hide()
    if (field === 'totp_secret') seed.hide()
    setForm((current) => {
      if (field !== 'site') return { ...current, [field]: value }
      const original = entry && normalizeSiteUrl(entry.site) === normalizeSiteUrl(value)
      return { ...current, site: value, icon_url: original ? embeddedIcon(entry.icon_url) : '' }
    })
  }

  function commitTagDraft(value = tagDraft) {
    const additions = value.split(/[,;]/)
    setForm((current) => ({ ...current, tags: normalizeTags([...current.tags, ...additions]) }))
    setTagDraft('')
  }

  function removeTag(tag) {
    setForm((current) => ({ ...current, tags: current.tags.filter((value) => value !== tag) }))
  }

  function onTagKeyDown(event) {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault()
      if (tagDraft.trim()) commitTagDraft()
    } else if (event.key === 'Backspace' && !tagDraft && form.tags.length) {
      removeTag(form.tags[form.tags.length - 1])
    }
  }

  async function submit(event) {
    event.preventDefault()
    if (!form.plateforme.trim() || (!form.mdp && !storedPassword) || saving) return
    setSaving(true)
    try {
      await onSave({
        ...form, tags: normalizeTags([...form.tags, ...tagDraft.split(/[,;]/)]),
        mdp: untouched('mdp') ? null : form.mdp,
        notes: untouched('notes') ? null : form.notes,
        totp_secret: untouched('totp_secret') ? null : normalizeTotpSecret(form.totp_secret),
      })
    } finally {
      setSaving(false)
    }
  }

  function setLength(value) {
    const length = Math.min(GENERATOR_MAX, Math.max(GENERATOR_MIN, Number(value) || GENERATOR_MIN))
    if (length !== generator.length) configureGenerator({ ...generator, length })
  }

  function configureGenerator(options) {
    setGenerator(options)
    // Le mot de passe doit déjà correspondre à la longueur si l’on enregistre aussitôt.
    if (generated.current) generate(options)
  }

  function generate(options = generator) {
    const password = onGenerate(options)
    if (password) {
      update('mdp', password, true)
    }
  }

  const lengthTone = lengthToneFor(generator.length)
  const autoRegen = Boolean(form.mdp) && generated.current

  useEffect(() => {
    let active = true
    if (!open || storedPassword) return undefined
    // Pendant le glissement, seule l’analyse de force est différée.
    const timer = setTimeout(async () => {
      const { passwordStrength } = await import('../../lib/passwordStrength.js')
      if (active) setStrength(passwordStrength(form.mdp, [form.plateforme, form.email, form.site]))
    }, autoRegen ? 120 : 0)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [form.mdp, form.plateforme, form.email, form.site, open, storedPassword, autoRegen])

  const suggestions = tagDraft.trim()
    ? knownTags.filter((tag) => tag.startsWith(tagDraft.trim().replace(/^#/, '').toLowerCase()) && !form.tags.includes(tag)).slice(0, 5)
    : []

  if (!open) return null
  return (
          <motion.section
            className="entry-panel entry-drawer"
            aria-label={entry?.plateforme ? 'Modifier l’accès' : 'Ajouter un identifiant'}
            initial={reduced ? { opacity: 0 } : { opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={reduced ? { duration: 0.01 } : { duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
          >
            <header className="drawer-heading">
              <h2>{entry?.plateforme ? 'Modifier l’accès' : 'Ajouter un identifiant'}</h2>
              <button className="icon-button" id="close-entry-drawer" type="button" onClick={onClose} aria-label="Fermer" title="Fermer">
                <X size={19} />
              </button>
            </header>

            <form onSubmit={submit}>
              <label><span>Nom du site ou de l’application</span><input id="plateforme" value={form.plateforme} onChange={(event) => update('plateforme', event.target.value)} placeholder="Gmail" autoFocus /></label>
              <label><span>Identifiant ou e-mail</span><input id="email" value={form.email} onChange={(event) => update('email', event.target.value)} placeholder="nom@exemple.com" /></label>
              <label>
                <span>Mot de passe</span>
                <div className="drawer-secret">
                  <KeyRound size={17} />
                  <input
                    id="mdp"
                    autoComplete="new-password"
                    spellCheck={false}
                    type={visible ? 'text' : 'password'}
                    value={storedPassword ? password.value ?? '' : form.mdp}
                    onChange={(event) => update('mdp', event.target.value)}
                    aria-busy={password.pending}
                    placeholder={password.pending ? 'Chargement…' : storedPassword ? '•'.repeat(12) : 'Mot de passe'}
                    title={storedPassword && !visible ? 'Affichez le mot de passe pour le modifier ou saisissez un nouveau mot de passe.' : undefined}
                  />
                  <button
                    type="button"
                    className="icon-button"
                    onClick={storedPassword ? password.toggle : () => setVisible((value) => !value)}
                    aria-label={password.pending ? 'Annuler l’affichage du mot de passe' : visible ? 'Masquer le mot de passe' : 'Afficher le mot de passe'}
                  >
                    {visible ? <EyeOff size={17} /> : <Eye size={17} />}
                  </button>
                </div>
              </label>
              <button id="generer" className="secondary-button generator-button" type="button" onClick={() => generate()}>
                <Sparkles size={16} /> Générer un mot de passe
              </button>
              <fieldset className="generator-options">
                <legend className="sr-only">Options du générateur</legend>
                <div className="generator-length-head">
                  <label htmlFor="generator-length">Longueur</label>
                  <span className={`generator-length-badge ${lengthTone.level}`}>
                    <output id="generator-length-value" htmlFor="generator-length">{generator.length}</output>
                    <small>{lengthTone.label}</small>
                  </span>
                </div>
                <div className="generator-length-control">
                  <Slider
                    id="generator-length"
                    ariaLabel="Longueur"
                    decreaseLabel="Diminuer la longueur"
                    increaseLabel="Augmenter la longueur"
                    value={generator.length}
                    min={GENERATOR_MIN}
                    max={GENERATOR_MAX}
                    formatValue={(value) => `${Math.round(value)} caractères`}
                    onChange={setLength}
                  />
                </div>
                <div className="generator-presets" role="group" aria-label="Longueurs rapides">
                  {GENERATOR_PRESETS.map((preset) => (
                    <button key={preset} type="button" aria-pressed={generator.length === preset} onClick={() => setLength(preset)}>{preset}</button>
                  ))}
                </div>
                <div className="generator-switches">
                  {generatorToggles.map(({ key, id, label, hint }) => (
                    <div className="generator-switch" key={key}>
                      <label className="generator-switch-text" htmlFor={id}><span>{label}</span><small>{hint}</small></label>
                      <Switch id={id} label={label} checked={generator[key]} onChange={(checked) => configureGenerator({ ...generator, [key]: checked })} />
                    </div>
                  ))}
                </div>
                {autoRegen && <p className="generator-note">Le mot de passe se met à jour avec les options.</p>}
              </fieldset>
              {(password.error || notes.error || seed.error) && <p role="alert">{password.error || notes.error || seed.error}</p>}
              <div className="strength-line"><span>Force : {strength.label}</span><span className={`strength-dot ${strength.level}`} style={{ '--strength-score': `${strength.score}%` }} /></div>
              {strength.suggestions?.length > 0 && <p className="strength-advice">{strength.suggestions[0]}</p>}
              <label><span>Adresse du site</span><input id="entry-site" type="text" inputMode="url" value={form.site} onChange={(event) => update('site', event.target.value)} placeholder="exemple.com ou https://exemple.com" /></label>
              <div className="site-icon-preview" aria-live="polite">
                {iconPreview.iconUrl ? <img src={iconPreview.iconUrl} alt="" onError={onIconError} /> : <span className={iconLoading ? 'is-loading' : undefined}>{iconPreview.fallbackLabel}</span>}
                <small>{iconLoading ? 'Recherche de l’icône…' : iconPreview.iconUrl ? 'Icône du site détectée' : form.site.trim() ? 'Aucune icône trouvée : les initiales seront affichées' : 'Icône par défaut'}</small>
              </div>
              {untouched('totp_secret') && entry.has_totp && <button className="secondary-button" type="button" onClick={seed.toggle}>{seed.value === null ? 'Afficher' : 'Masquer'} la clé 2FA</button>}
              <label><span>Code de double vérification (facultatif)</span><input id="entry-totp" autoComplete="off" spellCheck={false} autoCorrect="off" placeholder={untouched('totp_secret') && entry.has_totp ? 'Inchangé' : 'Clé secrète donnée par le site'} value={seed.value ?? form.totp_secret} onChange={(event) => update('totp_secret', event.target.value)} /></label>
              <div className="tag-field">
                <label htmlFor="entry-tags">Étiquettes</label>
                <div className="tag-input">
                  <Hash size={15} aria-hidden="true" />
                  {form.tags.map((tag) => (
                    <TagChip className="tag-chip" key={tag} tag={tag}>
                      <button type="button" onClick={() => removeTag(tag)} aria-label={`Retirer l’étiquette ${tag}`}><X size={12} /></button>
                    </TagChip>
                  ))}
                  <input id="entry-tags" value={tagDraft} onChange={(event) => setTagDraft(event.target.value)} onKeyDown={onTagKeyDown} onBlur={() => { if (tagDraft.trim()) commitTagDraft() }} placeholder={form.tags.length ? '' : 'travail, banque…'} autoComplete="off" />
                </div>
                {suggestions.length > 0 && (
                  <div className="tag-suggestions" role="group" aria-label="Étiquettes existantes">
                    {suggestions.map((tag) => (
                      <TagChip key={tag} tag={tag} as="button" type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => commitTagDraft(tag)} />
                    ))}
                  </div>
                )}
              </div>
              {untouched('notes') && entry.has_notes && <button className="secondary-button" type="button" onClick={notes.toggle}>{notes.value === null ? 'Afficher' : 'Masquer'} les notes</button>}
              <label><span>Notes</span><textarea id="entry-notes" autoComplete="off" spellCheck={false} autoCorrect="off" rows="4" placeholder={untouched('notes') && entry.has_notes ? 'Inchangé' : ''} value={notes.value ?? form.notes} onChange={(event) => update('notes', event.target.value)} /></label>
              <div className="drawer-actions">
                <button type="button" className="secondary-button" onClick={onClose}>Annuler</button>
                <button type="submit" className="primary-button btn-ajouter" disabled={!form.plateforme.trim() || (!form.mdp && !storedPassword) || saving}>{saving ? 'Enregistrement…' : 'Enregistrer'}</button>
              </div>
            </form>
          </motion.section>
  )
}
