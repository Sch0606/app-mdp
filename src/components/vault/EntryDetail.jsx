import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { useEffect, useState } from 'react'
import { ArrowLeft, ArrowUpRight, Check, Copy, Edit3, Eye, EyeOff, Link2, NotebookText, Star, Trash2, UserRound } from '../ui/icons.js'
import { DecryptedText } from '../ui/index.js'
import { useFlash } from '../../hooks/useFlash.js'
import { EntryAvatar, TotpCode } from './entryParts.jsx'
import { TagChip } from './TagChip.jsx'

const dateFormatter = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'long', timeStyle: 'short' })

function siteLabel(site = '') {
  try {
    return new URL(site.includes('://') ? site : `https://${site}`).host.replace(/^www\./, '')
  } catch (_) {
    return site
  }
}

function CopyButton({ copied, label, onClick }) {
  const reduced = useReducedMotion()
  return (
    <button className={`detail-icon-button${copied ? ' is-done' : ''}`} type="button" onClick={onClick} aria-label={label} title={label}>
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span key={copied ? 'done' : 'copy'} initial={{ opacity: 0, scale: 0.6 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.6 }} transition={{ duration: reduced ? 0 : 0.14 }}>
          {copied ? <Check size={17} /> : <Copy size={17} />}
        </motion.span>
      </AnimatePresence>
    </button>
  )
}

function Field({ icon, label, children, actions }) {
  return (
    <div className="detail-field">
      <span className="detail-field-icon">{icon}</span>
      <div className="detail-field-body">
        <span className="detail-field-label">{label}</span>
        <div className="detail-field-value">{children}</div>
      </div>
      {actions && <div className="detail-field-actions">{actions}</div>}
    </div>
  )
}

// Fiche d'un accès, affichée à droite de la liste. Lecture d'abord : chaque valeur se
// copie d'un clic, le mot de passe se révèle avec un effet de déchiffrement.
export function EntryDetail({ entry, onAction }) {
  const reduced = useReducedMotion()
  const [revealed, setRevealed] = useState(false)
  const [strength, setStrength] = useState(null)

  useEffect(() => {
    let active = true
    import('../../lib/passwordStrength.js').then(({ passwordStrength }) => {
      if (active) setStrength(passwordStrength(entry.mdp, [entry.plateforme, entry.email, entry.site]))
    })
    return () => { active = false }
  }, [entry.mdp, entry.plateforme, entry.email, entry.site])
  const [copied, flash] = useFlash()

  useEffect(() => { setRevealed(false) }, [entry.category, entry.index])

  function copy(field, value, message) {
    onAction('copy', { value, message })
    flash(field)
  }

  // Les dates du coffre sont en secondes ; une valeur en millisecondes reste lisible.
  const stamp = Number(entry.updated_at)
  const updatedAt = stamp ? dateFormatter.format(new Date(stamp > 1e12 ? stamp : stamp * 1000)) : null

  return (
    <section className="entry-detail" aria-label={`Fiche de ${entry.plateforme}`}>
      <header className="detail-hero">
        <button className="detail-icon-button detail-back" type="button" aria-label="Retour à la liste" onClick={() => onAction('select-entry', null)}><ArrowLeft size={18} /></button>
        <EntryAvatar entry={entry} size="lg" />
        <div className="detail-title">
          <h2>{entry.plateforme}</h2>
          <p>{entry.category}{entry.site ? <> · <button type="button" className="detail-site-link" onClick={() => onAction('open-site', entry)}>{siteLabel(entry.site)}<ArrowUpRight size={13} /></button></> : null}</p>
        </div>
        <div className="detail-hero-actions">
          <button className={`detail-icon-button detail-favorite${entry.favorite ? ' active' : ''}`} type="button" aria-pressed={Boolean(entry.favorite)} aria-label={entry.favorite ? 'Retirer des favoris' : 'Ajouter aux favoris'} title={entry.favorite ? 'Retirer des favoris' : 'Ajouter aux favoris'} onClick={() => onAction('favorite', entry)}>
            <motion.span key={entry.favorite ? 'on' : 'off'} initial={reduced || !entry.favorite ? false : { scale: 0.4, rotate: -30 }} animate={{ scale: 1, rotate: 0 }} transition={{ type: 'spring', stiffness: 600, damping: 18 }}>
              <Star size={18} weight={entry.favorite ? 'Filled' : 'Outline'} />
            </motion.span>
          </button>
          <button className="secondary-button" id="detail-share" type="button" onClick={() => onAction('share-entry', entry)}><Link2 size={16} /> Partager</button>
          <button className="primary-button" id="detail-edit" type="button" onClick={() => onAction('edit-entry', entry)}><Edit3 size={16} /> Modifier</button>
        </div>
      </header>

      <section className="detail-group" aria-label="Identifiants">
        <Field icon={<UserRound size={17} />} label="Identifiant" actions={entry.email ? <CopyButton copied={copied === 'email'} label="Copier l’identifiant" onClick={() => copy('email', entry.email, 'Identifiant copié.')} /> : null}>
          {entry.email ? <span className="detail-text">{entry.email}</span> : <span className="detail-empty">Aucun identifiant</span>}
        </Field>
        <Field
          icon={<span className={`detail-strength-dot ${strength?.level || 'medium'}`} />}
          label={<>Mot de passe <em className={`detail-strength ${strength?.level || 'medium'}`}>{strength?.label || 'Analyse'}</em></>}
          actions={<>
            <button className="detail-icon-button" id="detail-reveal" type="button" onClick={() => setRevealed((value) => !value)} aria-label={revealed ? 'Masquer le mot de passe' : 'Afficher le mot de passe'} title={revealed ? 'Masquer' : 'Afficher'}>
              {revealed ? <EyeOff size={17} /> : <Eye size={17} />}
            </button>
            <CopyButton copied={copied === 'password'} label="Copier le mot de passe" onClick={() => copy('password', entry.mdp, 'Mot de passe copié.')} />
          </>}
        >
          <span className="detail-secret" data-revealed={revealed || undefined}>
            {revealed
              ? (reduced ? entry.mdp : <DecryptedText key={entry.mdp} text={entry.mdp} animateOn="view" sequential speed={22} maxIterations={8} encryptedClassName="detail-cipher" />)
              : '•'.repeat(Math.min(Math.max(entry.mdp?.length || 0, 8), 18))}
          </span>
        </Field>
        {entry.totp_secret && (
          <Field icon={<span className="detail-totp-icon" />} label="Code de double vérification">
            <TotpCode entry={entry} onCopy={(target) => onAction('totp', target)} />
          </Field>
        )}
      </section>

      {entry.tags?.length > 0 && (
        <section className="detail-section" aria-label="Étiquettes">
          <h3>Étiquettes</h3>
          <div className="detail-tags">
            {entry.tags.map((tag) => (
              <TagChip key={tag} tag={tag} as="button" type="button" className="detail-tag" onClick={() => onAction('filter', `tag:${tag}`)} title={`Afficher les accès #${tag}`} />
            ))}
          </div>
        </section>
      )}

      {entry.notes && (
        <section className="detail-section" aria-label="Notes">
          <h3><NotebookText size={15} /> Notes</h3>
          <p className="detail-notes">{entry.notes}</p>
        </section>
      )}

      <footer className="detail-footer">
        <span>{updatedAt ? `Modifié le ${updatedAt}` : 'Date de modification inconnue'}</span>
        <button className="text-button detail-delete" id="detail-delete" type="button" onClick={() => onAction('delete-entry', entry)}><Trash2 size={15} /> Mettre à la corbeille</button>
      </footer>
    </section>
  )
}
