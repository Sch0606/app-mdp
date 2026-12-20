import { AlertTriangle, CalendarClock, Copy, ExternalLink, Globe2, KeyRound, ShieldAlert, ShieldCheck, ShieldQuestion } from '../ui/icons.js'
import { useEffect, useMemo, useState } from 'react'
import { tauri } from '../../lib/tauri.js'
import { useBreachCheck } from '../../hooks/useBreachCheck.js'
import { BreachCheck } from './BreachCheck.jsx'
import { Card, CountUp } from '../ui/index.js'

const CHANGE_ON_SITE_ISSUES = new Set(['breached', 'weak', 'reused', 'stale'])
const loadingTwoFactor = { status: 'loading', domains: new Set() }

const DISMISSED_DUPLICATES_KEY = 'clave-dismissed-duplicates'
const COMPARED_FIELDS = [
  ['plateforme', 'Nom'],
  ['email', 'Identifiant'],
  ['site', 'Site'],
  ['category', 'Catégorie'],
  ['has_password', 'Mot de passe'],
  ['has_totp', '2FA'],
  ['has_notes', 'Notes'],
  ['updated_at', 'Modifié le'],
]

// Seules des empreintes SHA-256 sont stockées : aucun domaine ni identifiant en clair.
async function hashPairKey(key) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function readDismissedDuplicates() {
  try {
    const value = JSON.parse(localStorage.getItem(DISMISSED_DUPLICATES_KEY) || '[]')
    return new Set(Array.isArray(value) ? value : [])
  } catch {
    return new Set()
  }
}

function comparedValue(entry, field) {
  const value = entry[field]
  if (field === 'has_password') return value ? '••••••••' : '—'
  if (field === 'has_totp') return value ? 'Configurée' : '—'
  if (field === 'has_notes') return value ? 'Présentes' : '—'
  if (field === 'updated_at') return Number(value) ? new Date(Number(value) * 1000).toLocaleDateString('fr-FR') : '—'
  return value || '—'
}

function DuplicateCard({ pairs, onAction, onDismiss }) {
  const [compared, setCompared] = useState('')
  return (
    <Card className="health-card duplicate-card" id="duplicate-card">
      <header>
        <span><Copy size={18} /></span>
        <div>
          <h3>Doublons possibles</h3>
          <p>Même site et même identifiant. « Fusionner » garde le mot de passe le plus récent et place l’autre dans la corbeille.</p>
        </div>
        <strong>{pairs.length}</strong>
      </header>
      {pairs.length ? (
        <div className="duplicate-list">
          {pairs.slice(0, 5).map((pair) => {
            const open = compared === pair.key
            return (
              <div className="duplicate-pair" key={pair.key}>
                <div className="duplicate-pair-summary">
                  <span>
                    <strong>{pair.keep.plateforme || pair.domain}</strong>
                    <small>{pair.keep.email} · {pair.keep.category}{pair.drop.category !== pair.keep.category ? ` / ${pair.drop.category}` : ''}</small>
                  </span>
                  <div className="duplicate-actions">
                    <button type="button" className="secondary-button" aria-expanded={open} onClick={() => setCompared(open ? '' : pair.key)}>{open ? 'Masquer' : 'Comparer'}</button>
                    <button type="button" className="secondary-button" onClick={() => onAction('merge-duplicates', { keep: pair.keep, drop: pair.drop })}>Fusionner</button>
                    <button type="button" className="secondary-button" onClick={() => onDismiss(pair.key)}>Ce ne sont pas des doublons</button>
                  </div>
                </div>
                {open && (
                  <table className="duplicate-compare">
                    <thead>
                      <tr><th scope="col"><span className="sr-only">Champ</span></th><th scope="col">Conservée</th><th scope="col">Corbeille</th></tr>
                    </thead>
                    <tbody>
                      {COMPARED_FIELDS.map(([field, label]) => {
                        const differs = {
                          has_password: pair.password_differs, has_notes: pair.notes_differ, has_totp: pair.totp_differs,
                        }[field] ?? (String(pair.keep[field] || '') !== String(pair.drop[field] || ''))
                        return (
                          <tr key={field} className={differs ? 'differs' : undefined}>
                            <th scope="row">{label}</th>
                            <td>{comparedValue(pair.keep, field)}</td>
                            <td>{comparedValue(pair.drop, field)}{differs && field === 'has_password' && <em> (différent)</em>}</td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                )}
              </div>
            )
          })}
          {pairs.length > 5 && <small>{pairs.length - 5} autre{pairs.length - 5 > 1 ? 's' : ''} paire{pairs.length - 5 > 1 ? 's' : ''}</small>}
        </div>
      ) : (
        <p className="health-empty">Aucun doublon détecté.</p>
      )}
    </Card>
  )
}

function formatCount(count) {
  return new Intl.NumberFormat('fr-FR').format(count)
}

function issueCount(issues) {
  return issues.reduce((total, issue) => total + issue.entries.length, 0)
}

export function HealthView({ report, entries, onAction }) {
  const breach = useBreachCheck(entries)
  const [duplicates, setDuplicates] = useState([])
  const [dismissed, setDismissed] = useState(readDismissedDuplicates)
  const [twoFactor, setTwoFactor] = useState(loadingTwoFactor)
  const [supportsTwoFactor, setSupportsTwoFactor] = useState(null)
  useEffect(() => {
    let active = true
    setDuplicates([])
    if (!report?.pairs?.length) return
    const lookup = new Map(entries.map(entry => [entry.reference, entry]))
    import('../../lib/passwordStrength.js').then(async ({ duplicatePairKey }) => {
      const pairs = await Promise.all(report.pairs.map(async pair => {
        const keep = lookup.get(pair.keep)
        const drop = lookup.get(pair.drop)
        if (!keep || !drop) return null
        return { ...pair, keep, drop, key: await hashPairKey(duplicatePairKey(keep, drop)) }
      }))
      if (active) setDuplicates(pairs.filter(Boolean))
    })
    return () => { active = false }
  }, [entries, report])

  // Annuaire 2fa.directory : la 2FA n’est recommandée que si le service la propose.
  useEffect(() => {
    let active = true
    import('../../lib/passwordStrength.js').then(({ supportsTwoFactor: matcher }) => {
      if (active) setSupportsTwoFactor(() => matcher)
    })
    tauri.invoke('domaines_2fa')
      .then((domains) => {
        if (active) setTwoFactor({ status: 'done', domains: new Set(Array.isArray(domains) ? domains : []) })
      })
      .catch(() => {
        if (active) setTwoFactor({ status: 'error', domains: new Set() })
      })
    return () => { active = false }
  }, [])

  function dismissDuplicate(key) {
    setDismissed((current) => {
      const next = new Set(current).add(key)
      try { localStorage.setItem(DISMISSED_DUPLICATES_KEY, JSON.stringify([...next])) } catch { /* stockage indisponible */ }
      return next
    })
  }

  const visibleDuplicates = useMemo(() => duplicates.filter((pair) => !dismissed.has(pair.key)), [dismissed, duplicates])

  const issues = useMemo(() => [
    {
      id: 'breached',
      title: 'Mots de passe divulgués',
      icon: <ShieldAlert size={18} />,
      advice: 'Changez en priorité les mots de passe trouvés dans des fuites connues.',
      breach: true,
      entries: entries.filter((entry) => breach.counts.has(entry.reference)),
    },
    {
      id: 'weak',
      title: 'Mots de passe faibles',
      icon: <AlertTriangle size={18} />,
      advice: 'Remplacez-les par des mots de passe longs et uniques.',
      entries: entries.filter((entry) => report?.indicators?.[entry.reference]?.level === 'weak'),
    },
    {
      id: 'reused',
      title: 'Mots de passe réutilisés',
      icon: <KeyRound size={18} />,
      advice: 'Utilisez un mot de passe différent pour chaque accès.',
      entries: entries.filter((entry) => report?.indicators?.[entry.reference]?.reused),
    },
    {
      id: 'stale',
      title: 'Anciens mots de passe',
      icon: <CalendarClock size={18} />,
      advice: 'Ces mots de passe n’ont pas changé depuis longtemps : renouvelez ceux des accès importants.',
      entries: entries.filter((entry) => report?.indicators?.[entry.reference]?.stale),
    },
    {
      id: 'totp',
      title: 'Double vérification non activée',
      icon: <ShieldQuestion size={18} />,
      advice: twoFactor.status === 'error'
        ? 'Impossible de vérifier pour le moment quels sites proposent la double vérification.'
        : 'Ces sites peuvent demander un code en plus du mot de passe : activez-le pour mieux protéger l’accès.',
      pending: twoFactor.status === 'loading' || !supportsTwoFactor,
      entries: twoFactor.status === 'done' && supportsTwoFactor
        ? entries.filter((entry) => !entry.has_totp && supportsTwoFactor(entry.site, twoFactor.domains))
        : [],
    },
    {
      id: 'site',
      title: 'Accès sans adresse de site',
      icon: <Globe2 size={18} />,
      advice: 'Ajoutez l’adresse du site pour le retrouver plus facilement et afficher son logo.',
      entries: entries.filter((entry) => !entry.site),
    },
  ], [breach.counts, entries, report, supportsTwoFactor, twoFactor])

  const analyzed = !!report?.indicators
  const visibleIssues = analyzed ? issues : issues.filter(issue => !['weak', 'reused', 'stale'].includes(issue.id))
  const totalIssues = issueCount(issues) + visibleDuplicates.length

  return (
    <div className="health-view" id="health-view">
      <Card className="health-hero" role="region" aria-label="Santé du coffre">
        <span className="health-hero-icon"><ShieldCheck size={24} /></span>
        <div>
          <p className="section-label">Santé du coffre</p>
          <h2>{report?.score != null ? <><CountUp to={report.score} duration={0.9} />/100</> : '—'}</h2>
          <span>{report?.error ? 'Analyse indisponible' : !report ? 'Analyse en cours' : <>{report.label} · {totalIssues ? `${totalIssues} point${totalIssues > 1 ? 's' : ''} à vérifier` : 'Aucune action urgente'}</>}</span>
          {report?.truncated && <p>Seuls les 10 000 premiers doublons sont affichés.</p>}
        </div>
      </Card>

      <div className="health-grid">
        {analyzed && <DuplicateCard pairs={visibleDuplicates} onAction={onAction} onDismiss={dismissDuplicate} />}
        {visibleIssues.map((issue) => (
          <Card className="health-card" key={issue.id}>
            <header>
              <span>{issue.icon}</span>
              <div>
                <h3>{issue.title}</h3>
                <p>{issue.advice}</p>
              </div>
              <strong>{(issue.breach && !breach.complete && !issue.entries.length) || issue.pending ? '–' : issue.entries.length}</strong>
            </header>
            {issue.breach && <BreachCheck breach={breach} />}
            {issue.entries.length ? (
              <div className="health-entry-list">
                {issue.entries.slice(0, 5).map((entry) => (
                  <div className="health-entry" key={`${issue.id}-${entry.category}-${entry.index}`}>
                    <button type="button" onClick={() => onAction('edit-entry', entry)}>
                      <span><strong>{entry.plateforme || 'Accès sans nom'}</strong><small>{issue.breach ? `Vu ${formatCount(breach.counts.get(entry.reference))} fois` : entry.email || entry.category}</small></span>
                      <em>Corriger</em>
                    </button>
                    {CHANGE_ON_SITE_ISSUES.has(issue.id) && entry.site && (
                      <button type="button" className="health-change-site" title={`Ouvrir la page de changement de mot de passe de ${entry.plateforme || entry.site}`} onClick={() => onAction('change-password-on-site', entry)}>
                        <ExternalLink size={14} /> <em>Changer sur le site</em>
                      </button>
                    )}
                  </div>
                ))}
                {issue.entries.length > 5 && <small>{issue.entries.length - 5} autre{issue.entries.length - 5 > 1 ? 's' : ''} entrée{issue.entries.length - 5 > 1 ? 's' : ''}</small>}
              </div>
            ) : (!issue.breach || (breach.complete && !breach.error && !breach.busy)) && (
              <p className="health-empty">{issue.pending ? 'Vérification des sites compatibles…' : issue.id === 'totp' && twoFactor.status === 'error' ? 'Aucune recommandation sans l’annuaire 2FA.' : issue.breach ? 'Aucune fuite connue pour ces mots de passe.' : 'Aucun problème détecté.'}</p>
            )}
          </Card>
        ))}
      </div>
    </div>
  )
}