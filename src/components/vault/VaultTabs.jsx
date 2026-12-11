import { Segmented } from '../ui/index.js'

const tabs = [
  { value: 'access', label: 'Accès' },
  { value: 'health', label: 'Santé' },
  { value: 'history', label: 'Historique' },
  { value: 'trash', label: 'Corbeille' },
]

export function VaultTabs({ view, onChange }) {
  return (
    <Segmented
      semantics="tabs"
      className="vault-tabs"
      itemClassName="vault-tab"
      ariaLabel="Vues du coffre"
      items={tabs}
      value={view}
      onChange={onChange}
    />
  )
}
