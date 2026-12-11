import { AnimatePresence, motion, useReducedMotion } from 'framer-motion'
import { Eye, EyeOff, Hash, KeyRound, Minus, Plus, Sparkles, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { normalizeSiteUrl, normalizeTags, normalizeTotpSecret, siteIconFallback } from '../../lib/security.js'
import { tauri } from '../../lib/tauri.js'
import { softSpring } from '../../motion/presets.js'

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

export function EntryDrawer({ open, entry, onClose, onSave, onGenerate }) {
  const reduced = useReducedMotion()
  const [form, setForm] = useState(blankEntry)
  const [visible, setVisible] = useState(false)
  const [saving, setSaving] = useState(false)
  const [generator, setGenerator] = useState(defaultGenerator)
  const [iconPreview, setIconPreview] = useState(siteIconFallback('', ''))
  const [strength, setStrength] = useState(pendingStrength)
  const [tagDraft, setTagDraft] = useState('')
  const [iconLoading, setIconLoading] = useState(false)
  const iconRequest = useRef(0)
  const lastGenerated = useRef('')

  useEffect(() => {
    setForm(entry ? { ...blankEntry, ...entry, tags: entry.tags || [] } : blankEntry)
    setVisible(false)
    setTagDraft('')
  }, [entry, open])

  useEffect(() => {
    setIconPreview(form.icon_url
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
    if (entry?.icon_url && normalizeSiteUrl(entry.site) === normalizedSite) {
      setIconLoading(false)
      return undefined
    }
    setIconLoading(true)
    const timer = setTimeout(async () => {
      try {
        const result = await tauri.invoke('resoudre_icone_site', { site: normalizedSite, service: form.plateforme })
        if (iconRequest.current === requestId) update('icon_url', result?.iconUrl || '')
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

  function update(field, value) {
    setForm((current) => ({ ...current, [field]: value }))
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
    if (!form.plateforme.trim() || !form.mdp || saving) return
    setSaving(true)
    try {
      await onSave({ ...form, tags: normalizeTags([...form.tags, ...tagDraft.split(/[,;]/)]), totp_secret: normalizeTotpSecret(form.totp_secret) })
    } finally {
      setSaving(false)
    }
  }

  function setLength(value) {
    const length = Math.min(GENERATOR_MAX, Math.max(GENERATOR_MIN, Number(value) || GENERATOR_MIN))
    setGenerator((current) => ({ ...current, length }))
  }

  async function generate(options = generator) {
    const password = await onGenerate(options)
    if (password) {
      lastGenerated.current = password
      update('mdp', password)
    }
  }

  const lengthTone = lengthToneFor(generator.length)
  // Tant que le champ contient le dernier mot de passe généré, changer une
  // option le régénère : l’utilisateur voit l’effet sans recliquer.
  const autoRegen = Boolean(form.mdp) && form.mdp === lastGenerated.current

  useEffect(() => {
    if (!open || !autoRegen) return undefined
    const timer = setTimeout(() => { generate(generator) }, 120)
    return () => clearTimeout(timer)
  }, [generator])

  useEffect(() => {
    let active = true
    if (!open) return undefined
    import('../../lib/passwordStrength.js').then(({ passwordStrength }) => {
      if (active) setStrength(passwordStrength(form.mdp, [form.plateforme, form.email, form.site]))
    })
    return () => { active = false }
  }, [form.mdp, form.plateforme, form.email, form.site, open])

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.button
            type="button"
            className="drawer-backdrop"
            aria-label="Fermer l’éditeur"
            onClick={onClose}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduced ? 0.01 : 0.16 }}
          />
          <motion.aside
            className="entry-panel entry-drawer"
            aria-label={entry ? 'Modifier l’accès' : 'Nouvel accès'}
            initial={reduced ? { opacity: 0 } : { opacity: 0, x: 28 }}
            animate={{ opacity: 1, x: 0 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, x: 12 }}
            transition={reduced ? { duration: 0.01 } : softSpring}
          >
            <header className="drawer-heading">
              <h2>{entry ? 'Modifier l’accès' : 'Nouvel accès'}</h2>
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
                  <input id="mdp" type={visible ? 'text' : 'password'} value={form.mdp} onChange={(event) => update('mdp', event.target.value)} placeholder="Mot de passe" />
                  <button type="button" className="icon-button" onClick={() => setVisible((value) => !value)} aria-label={visible ? 'Masquer le mot de passe' : 'Afficher le mot de passe'}>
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
                  <button type="button" className="generator-step" aria-label="Raccourcir d’un caractère" disabled={generator.length <= GENERATOR_MIN} onClick={() => setLength(generator.length - 1)}><Minus size={14} /></button>
                  <input id="generator-length" type="range" min={GENERATOR_MIN} max={GENERATOR_MAX} value={generator.length} aria-valuetext={`${generator.length} caractères`} style={{ '--fill': `${((generator.length - GENERATOR_MIN) / (GENERATOR_MAX - GENERATOR_MIN)) * 100}%` }} onChange={(event) => setLength(event.target.value)} />
                  <button type="button" className="generator-step" aria-label="Allonger d’un caractère" disabled={generator.length >= GENERATOR_MAX} onClick={() => setLength(generator.length + 1)}><Plus size={14} /></button>
                </div>
                <div className="generator-presets" role="group" aria-label="Longueurs rapides">
                  {GENERATOR_PRESETS.map((preset) => (
                    <button key={preset} type="button" aria-pressed={generator.length === preset} onClick={() => setLength(preset)}>{preset}</button>
                  ))}
                </div>
                <div className="generator-switches">
                  {generatorToggles.map(({ key, id, label, hint }) => (
                    <label className="generator-switch" key={key} htmlFor={id}>
                      <span className="generator-switch-text"><span>{label}</span><small>{hint}</small></span>
                      <input id={id} type="checkbox" role="switch" checked={generator[key]} onChange={(event) => setGenerator((current) => ({ ...current, [key]: event.target.checked }))} />
                      <span className="generator-switch-track" aria-hidden="true"><span /></span>
                    </label>
                  ))}
                </div>
                {autoRegen && <p className="generator-note">Le mot de passe se met à jour avec les options.</p>}
              </fieldset>
              <div className="strength-line"><span>Force : {strength.label}</span><span className={`strength-dot ${strength.level}`} style={{ '--strength-score': `${strength.score}%` }} /></div>
              {strength.suggestions.length > 0 && <p className="strength-advice">{strength.suggestions[0]}</p>}
              <label><span>Adresse du site</span><input id="entry-site" type="text" inputMode="url" value={form.site} onChange={(event) => update('site', event.target.value)} placeholder="exemple.com ou https://exemple.com" /></label>
              <div className="site-icon-preview" aria-live="polite">
                {iconPreview.iconUrl ? <img src={iconPreview.iconUrl} alt="" onError={onIconError} /> : <span className={iconLoading ? 'is-loading' : undefined}>{iconPreview.fallbackLabel}</span>}
                <small>{iconLoading ? 'Recherche de l’icône…' : iconPreview.iconUrl ? 'Icône du site détectée' : form.site.trim() ? 'Aucune icône trouvée : les initiales seront affichées' : 'Icône par défaut'}</small>
              </div>
              <label><span>Code de double vérification (facultatif)</span><input id="entry-totp" value={form.totp_secret} onChange={(event) => update('totp_secret', event.target.value)} placeholder="Clé secrète donnée par le site" /></label>
              <div className="tag-field">
                <label htmlFor="entry-tags">Étiquettes</label>
                <div className="tag-input">
                  <Hash size={15} aria-hidden="true" />
                  {form.tags.map((tag) => (
                    <span className="tag-chip" key={tag}>
                      #{tag}
                      <button type="button" onClick={() => removeTag(tag)} aria-label={`Retirer l’étiquette ${tag}`}><X size={12} /></button>
                    </span>
                  ))}
                  <input id="entry-tags" value={tagDraft} onChange={(event) => setTagDraft(event.target.value)} onKeyDown={onTagKeyDown} onBlur={() => { if (tagDraft.trim()) commitTagDraft() }} placeholder={form.tags.length ? '' : 'travail, banque…'} />
                </div>
              </div>
              <label><span>Notes</span><textarea id="entry-notes" rows="4" value={form.notes} onChange={(event) => update('notes', event.target.value)} /></label>
              <div className="drawer-actions">
                <button type="button" className="secondary-button" onClick={onClose}>Annuler</button>
                <button type="submit" className="primary-button btn-ajouter" disabled={!form.plateforme.trim() || !form.mdp || saving}>{saving ? 'Enregistrement…' : 'Enregistrer'}</button>
              </div>
            </form>
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  )
}
