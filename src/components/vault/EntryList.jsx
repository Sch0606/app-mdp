import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { Check, Copy, Ellipsis, KeyRound, Star } from '../ui/icons.js'
import { memo, useEffect, useState } from 'react'
import { EntryAvatar, TotpCode } from './entryParts.jsx'
import { TagChip } from './TagChip.jsx'
import { useFlash } from '../../hooks/useFlash.js'

const EntryRow = memo(function EntryRow({ entry, strength, reduced, animationIndex, selected, copied, onSelect, onEdit, onCopy, onFavorite, onTotp, onMenu }) {
  return (
    <motion.article
      layout={reduced ? false : 'position'}
      className={`entry-row${selected ? ' selected' : ''}`}
      data-category={entry.category}
      data-index={entry.index}
      aria-current={selected ? 'true' : undefined}
      initial={reduced ? { opacity: 0 } : { opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.98, transition: { duration: 0.12 } }}
      transition={{ duration: reduced ? 0.01 : 0.22, ease: [0.22, 1, 0.36, 1], delay: reduced ? 0 : Math.min(animationIndex, 10) * 0.016 }}
      onContextMenu={(event) => { event.preventDefault(); onMenu(event, entry) }}
      onDoubleClick={() => onEdit(entry)}
    >
      {selected && <motion.span className="entry-row-selection" layoutId={reduced ? undefined : 'entry-row-selection'} transition={{ type: 'spring', stiffness: 520, damping: 42 }} aria-hidden="true" />}
      <button className="entry-open" type="button" onClick={() => onSelect(entry)} aria-label={`Afficher ${entry.plateforme}`} />
      <EntryAvatar entry={entry} />
      <div className="entry-summary">
        <strong>{entry.plateforme}</strong>
        <span className="entry-meta">
          <span>{entry.email || 'Sans identifiant'}</span>
          <span className={`strength-badge ${strength?.level || 'medium'}`}>{strength?.label || 'Analyse'}</span>
          {entry.tags?.slice(0, 2).map((tag) => <TagChip key={tag} tag={tag} className="entry-tag" />)}
          {entry.tags?.length > 2 && <span className="entry-tag entry-tag-more">+{entry.tags.length - 2}</span>}
        </span>
      </div>
      {entry.totp_secret ? <TotpCode entry={entry} onCopy={onTotp} /> : null}
      <div className="entry-actions">
        <button className={`entry-favorite${entry.favorite ? ' active' : ''}`} type="button" onClick={() => onFavorite(entry)} aria-label={entry.favorite ? 'Retirer des favoris' : 'Ajouter aux favoris'} aria-pressed={Boolean(entry.favorite)} title={entry.favorite ? 'Retirer des favoris' : 'Ajouter aux favoris'}>
          <motion.span key={entry.favorite ? 'on' : 'off'} initial={reduced || !entry.favorite ? false : { scale: 0.4, rotate: -30 }} animate={{ scale: 1, rotate: 0 }} transition={{ type: 'spring', stiffness: 600, damping: 18 }}>
            <Star size={17} weight={entry.favorite ? 'Filled' : 'Outline'} />
          </motion.span>
        </button>
        <button className={`entry-copy icon-button${copied ? ' is-done' : ''}`} type="button" onClick={() => onCopy(entry.mdp, 'Mot de passe copié.', entry)} aria-label={`Copier le mot de passe de ${entry.plateforme}`} title="Copier le mot de passe">
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.span key={copied ? 'done' : 'copy'} initial={{ opacity: 0, scale: 0.6 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.6 }} transition={{ duration: reduced ? 0 : 0.14 }}>
              {copied ? <Check size={17} /> : <Copy size={17} />}
            </motion.span>
          </AnimatePresence>
        </button>
        <button className="entry-more icon-button" type="button" onClick={(event) => onMenu(event, entry)} aria-label={`Actions pour ${entry.plateforme}`} title="Actions">
          <Ellipsis size={19} />
        </button>
      </div>
    </motion.article>
  )
})

export function EntryList({ entries, strengthEntries = entries, selected, onSelect, onEdit, onCopy, onFavorite, onTotp, onMenu, onNew }) {
  const reduced = useReducedMotion()
  const [copiedKey, flashCopied] = useFlash()
  const copy = (value, message, entry) => {
    onCopy(value, message)
    if (entry) flashCopied(`${entry.category}-${entry.index}`)
  }
  const [strengths, setStrengths] = useState(new Map())

  useEffect(() => {
    let active = true
    import('../../lib/passwordStrength.js').then(({ passwordStrength }) => {
      const next = new Map()
      strengthEntries.forEach((entry) => {
        const key = `${entry.category}-${entry.index}`
        next.set(key, passwordStrength(entry.mdp, [entry.plateforme, entry.email, entry.site]))
      })
      if (active) setStrengths(next)
    })
    return () => { active = false }
  }, [strengthEntries])

  if (!entries.length) {
    return (
      <div id="liste-mdp" className="entry-list">
        <div className="empty-vault">
          <span><KeyRound size={26} /></span>
          <h3>Aucun accès ici</h3>
          <p>Ajoutez votre premier accès, ou retirez le filtre sélectionné.</p>
          <button className="primary-button" id="empty-new-access" type="button" onClick={onNew}>Ajouter un accès</button>
        </div>
      </div>
    )
  }

  return (
    <div id="liste-mdp" className="entry-list">
      <AnimatePresence initial={false} mode="popLayout">
        {entries.map((entry, visibleIndex) => {
          const totpKey = `${entry.category}-${entry.index}`
          const strength = strengths.get(totpKey)
          return (
            <EntryRow
              key={totpKey}
              entry={entry}
              strength={strength}
              reduced={reduced}
              animationIndex={visibleIndex}
              selected={selected?.category === entry.category && selected?.index === entry.index}
              copied={copiedKey === totpKey}
              onSelect={onSelect}
              onEdit={onEdit}
              onCopy={copy}
              onFavorite={onFavorite}
              onTotp={onTotp}
              onMenu={onMenu}
            />
          )
        })}
      </AnimatePresence>
    </div>
  )
}
