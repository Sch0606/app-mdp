import { useState } from 'react'
import { Copy } from '../ui/icons.js'
import { Card } from '../ui/index.js'
import { HealthList } from './HealthList.jsx'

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

function comparedValue(entry, field) {
  const value = entry[field]
  if (field === 'has_password') return value ? '••••••••' : '—'
  if (field === 'has_totp') return value ? 'Configurée' : '—'
  if (field === 'has_notes') return value ? 'Présentes' : '—'
  if (field === 'updated_at') return Number(value) ? new Date(Number(value) * 1000).toLocaleDateString('fr-FR') : '—'
  return value || '—'
}

export function DuplicateCard({ duplicates, onAction }) {
  const { status, pairs, dismiss } = duplicates
  const [compared, setCompared] = useState(null)
  const [merging, setMerging] = useState(false)

  async function merge({ keep, drop }) {
    setMerging(true)
    try {
      await onAction('merge-duplicates', { keep, drop })
    } finally {
      setMerging(false)
    }
  }

  return (
    <Card className="health-card duplicate-card" id="duplicate-card" role="group" aria-labelledby="duplicates-title" aria-busy={status === 'loading'}>
      <header>
        <span><Copy size={18} /></span>
        <div>
          <h3 id="duplicates-title">Doublons possibles</h3>
          <p>Même site et même identifiant. « Fusionner » garde le mot de passe le plus récent et place l’autre dans la corbeille.</p>
        </div>
        <strong>{status === 'done' ? pairs.length : '–'}</strong>
      </header>
      {pairs.length ? (
        <HealthList className="duplicate-list" items={pairs} noun="paire">
          {pair => {
            const open = compared === pair
            return (
              <div className="duplicate-pair" key={JSON.stringify([pair.keep.reference, pair.drop.reference])} role="group" aria-label={`${pair.keep.plateforme || pair.domain} · ${pair.keep.email}`}>
                <div className="duplicate-pair-summary">
                  <span>
                    <strong>{pair.keep.plateforme || pair.domain}</strong>
                    <small>{pair.keep.email} · {pair.keep.category}{pair.drop.category !== pair.keep.category ? ` / ${pair.drop.category}` : ''}</small>
                  </span>
                  <div className="duplicate-actions">
                    <button type="button" className="secondary-button" aria-expanded={open} onClick={() => setCompared(open ? null : pair)}>{open ? 'Masquer' : 'Comparer'}</button>
                    <button type="button" className="secondary-button" disabled={merging} onClick={() => merge(pair)}>Fusionner</button>
                    <button type="button" className="secondary-button" disabled={merging} onClick={() => dismiss(pair.key)}>Ce ne sont pas des doublons</button>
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
          }}
        </HealthList>
      ) : (
        <p className="health-empty" role="status">
          {status === 'loading' ? 'Recherche des doublons…' : status === 'error' ? 'Vérification des doublons indisponible.' : 'Aucun doublon détecté.'}
        </p>
      )}
    </Card>
  )
}
