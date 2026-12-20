import { AlertTriangle, CalendarClock, ExternalLink, Globe2, KeyRound, ShieldAlert, ShieldCheck, ShieldQuestion } from '../ui/icons.js'
import { useEffect, useMemo, useState } from 'react'
import { tauri } from '../../lib/tauri.js'
import { supportsTwoFactor } from '../../lib/healthDomains.js'
import { useBreachCheck } from '../../hooks/useBreachCheck.js'
import { useDuplicatePairs } from '../../hooks/useDuplicatePairs.js'
import { BreachCheck } from './BreachCheck.jsx'
import { DuplicateCard } from './DuplicateCard.jsx'
import { HealthList } from './HealthList.jsx'
import { Card, CountUp } from '../ui/index.js'

const CHANGE_ON_SITE_ISSUES = new Set(['breached', 'weak', 'reused', 'stale'])
const countFormat = new Intl.NumberFormat('fr-FR')
const noSites = { status: 'done', domains: new Set() }

function healthSummary({ report, total, duplicates, twoFactor, breach }) {
  if (report?.error) return 'Analyse indisponible'
  if (!report || duplicates.status === 'loading' || twoFactor.status === 'loading' || (breach.busy && !total)) {
    return 'Analyse en cours'
  }
  let summary = 'Aucune action urgente'
  if (total) {
    summary = `${total} point${total > 1 ? 's' : ''} à vérifier`
  } else if (report.truncated || duplicates.status === 'error' || twoFactor.status === 'error' || breach.error) {
    summary = 'Bilan partiel'
  } else if (breach.hasPasswords && !breach.complete) {
    summary = breach.checked ? 'Vérification des fuites à terminer' : 'Fuites non vérifiées'
  }
  return <>{report.label} · {summary}</>
}

export function HealthView({ report, entries, onAction }) {
  const breach = useBreachCheck(entries)
  const duplicates = useDuplicatePairs(entries, report?.pairs)
  const needsDirectory = entries.some(entry => entry.site && !entry.has_totp)
  const [directory, setDirectory] = useState({ status: 'loading' })
  const twoFactor = needsDirectory ? directory : noSites

  // L’annuaire est comparé localement, sans transmettre les sites du coffre.
  useEffect(() => {
    if (!needsDirectory) return
    let active = true
    tauri.invoke('domaines_2fa')
      .then(domains => {
        if (!Array.isArray(domains) || !domains.length || domains.some(domain => typeof domain !== 'string' || !domain.trim())) {
          throw new Error('Annuaire 2FA indisponible.')
        }
        if (active) setDirectory({ status: 'done', domains: new Set(domains) })
      })
      .catch(() => {
        if (active) setDirectory({ status: 'error' })
      })
    return () => { active = false }
  }, [needsDirectory])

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
      unavailable: twoFactor.status !== 'done',
      empty: twoFactor.status === 'loading' ? 'Vérification des sites compatibles…'
        : twoFactor.status === 'error' ? 'Aucune recommandation sans l’annuaire 2FA.' : null,
      entries: twoFactor.status === 'done'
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
  ], [breach.counts, entries, report, twoFactor])

  const analyzed = !!report?.indicators
  const visibleIssues = analyzed ? issues : issues.filter(issue => !['weak', 'reused', 'stale'].includes(issue.id))
  const totalIssues = visibleIssues.reduce((total, issue) => total + issue.entries.length, duplicates.pairs.length)
  const breachVerified = breach.complete && !breach.error && !breach.busy

  return (
    <div className="health-view" id="health-view">
      <Card className="health-hero" role="region" aria-label="Santé du coffre">
        <span className="health-hero-icon"><ShieldCheck size={24} /></span>
        <div>
          <p className="section-label">Santé du coffre</p>
          <h2 aria-label={report?.score != null ? `Score de ${report.score} sur 100` : undefined}>
            {report?.score != null ? <><CountUp to={report.score} duration={0.9} />/100</> : '—'}
          </h2>
          <span role="status">{healthSummary({ report, total: totalIssues, duplicates, twoFactor, breach })}</span>
          {report?.truncated && <p>Seuls les 10 000 premiers doublons sont affichés.</p>}
        </div>
      </Card>

      <div className="health-grid">
        {analyzed && <DuplicateCard duplicates={duplicates} onAction={onAction} />}
        {visibleIssues.map((issue) => (
          <Card className="health-card" key={issue.id} role="group" aria-labelledby={`health-${issue.id}-title`}>
            <header>
              <span>{issue.icon}</span>
              <div>
                <h3 id={`health-${issue.id}-title`}>{issue.title}</h3>
                <p>{issue.advice}</p>
              </div>
              <strong>{issue.unavailable || (issue.breach && !breachVerified && !issue.entries.length) ? '–' : issue.entries.length}</strong>
            </header>
            {issue.breach && <BreachCheck breach={breach} />}
            {issue.entries.length ? (
              <HealthList className="health-entry-list" items={issue.entries} noun="entrée">
                {entry => (
                  <div className="health-entry" key={entry.reference}>
                    <button type="button" onClick={() => onAction('edit-entry', entry)}>
                      <span>
                        <strong>{entry.plateforme || 'Accès sans nom'}</strong>
                        <small>{issue.breach ? `Vu ${countFormat.format(breach.counts.get(entry.reference))} fois` : entry.email || entry.category}</small>
                      </span>
                      <em>Corriger</em>
                    </button>
                    {CHANGE_ON_SITE_ISSUES.has(issue.id) && entry.site && (
                      <button
                        type="button"
                        className="health-change-site"
                        aria-label={`Changer sur le site de ${entry.plateforme || entry.site} · ${entry.email || entry.category}`}
                        title={`Ouvrir la page de changement de mot de passe de ${entry.plateforme || entry.site}`}
                        onClick={() => onAction('change-password-on-site', entry)}
                      >
                        <ExternalLink size={14} /> <em>Changer sur le site</em>
                      </button>
                    )}
                  </div>
                )}
              </HealthList>
            ) : (!issue.breach || breachVerified) && (
              <p className="health-empty">{issue.empty || (issue.breach ? 'Aucune fuite connue pour ces mots de passe.' : 'Aucun problème détecté.')}</p>
            )}
          </Card>
        ))}
      </div>
    </div>
  )
}
