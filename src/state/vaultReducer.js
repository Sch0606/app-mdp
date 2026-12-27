export const initialVaultState = Object.freeze({
  categories: { Perso: [] },
  tags: [],
  tagColors: {},
  activeCategory: 'Perso',
  query: '',
  filter: 'all',
  view: 'access',
  // Accès affiché dans la fiche de droite : { category, index } ou null.
  selected: null,
})

export function loadSnapshot(data) {
  if (!data?.categories || typeof data.categories !== 'object' || Array.isArray(data.categories) || !Array.isArray(data.tags)) {
    throw new Error('Chargement du coffre impossible.')
  }
  return { type: 'load', categories: data.categories, tags: data.tags, tagColors: data.tagColors ?? {} }
}

// Une position peut maintenant appartenir à un voisin. En cas de doute,
// laisser la fiche vide. La référence de version peut changer après édition.
function locateSelection(state, categories) {
  if (!state.selected) return null
  const { category, index } = state.selected
  const previous = state.categories[category]?.[index]
  if (!previous) return null
  let match = null
  for (const [name, rows] of Object.entries(categories)) {
    for (const [position, row] of rows.entries()) {
      const same = previous.identity
        ? row.identity === previous.identity
        : row === previous || (previous.reference && row.reference === previous.reference)
      if (!same) continue
      if (match) return null
      match = { category: name, index: position }
    }
  }
  return match
}

export function vaultReducer(state, action) {
  switch (action.type) {
    case 'load': {
      const categories = action.categories && Object.keys(action.categories).length
        ? action.categories
        : { Perso: [] }
      const activeCategory = Object.hasOwn(categories, state.activeCategory)
        ? state.activeCategory
        : Object.keys(categories)[0]
      // Une restauration ou un import d’accès peut apporter de nouvelles étiquettes.
      // Seul un catalogue complet peut en retirer.
      const tags = new Set(action.tags ?? state.tags)
      for (const entries of Object.values(categories)) {
        for (const entry of entries) {
          for (const tag of entry.tags || []) tags.add(tag)
        }
      }
      const candidate = locateSelection(state, categories)
      const current = candidate && categories[candidate.category][candidate.index]
      const inView = (category, entry) => {
        if (state.view === 'tags') return true
        if (state.view === 'favorites') return entry.favorite
        return category === activeCategory
      }
      const tag = state.filter.startsWith('tag:') && state.filter.slice(4)
      const matches = (category, entry) => {
        if (!inView(category, entry)) return false
        if (tag) return entry.tags?.includes(tag)
        if (state.filter === 'untagged') return !entry.tags?.length
        if (state.filter === 'favorites') return entry.favorite
        return true
      }
      const selected = current && matches(candidate.category, current) ? candidate : null
      const missingTag = tag && (state.view === 'tags'
        ? !tags.has(tag)
        : !Object.entries(categories).some(([category, entries]) => entries.some(entry => matches(category, entry))))
      const filter = missingTag ? 'all' : state.filter
      const tagColors = action.tagColors ?? state.tagColors
      return { ...state, categories, tags: [...tags], tagColors, activeCategory, selected, filter }
    }
    case 'select-category':
      return Object.hasOwn(state.categories, action.category)
        ? { ...state, activeCategory: action.category, view: 'access', query: '', filter: 'all', selected: null }
        : state
    case 'set-query':
      return { ...state, query: action.query }
    case 'set-filter':
      return { ...state, filter: action.filter }
    case 'tag-created':
      return state.view === 'tags'
        ? { ...state, query: '', filter: `tag:${action.name}`, selected: null }
        : state
    case 'replace-tag-filter':
      return state.view === 'tags' && state.filter === `tag:${action.previous}`
        ? { ...state, filter: action.next ? `tag:${action.next}` : 'all' }
        : state
    case 'set-view':
      if (['favorites', 'tags'].includes(action.view) || ['favorites', 'tags'].includes(state.view)) {
        return { ...state, view: action.view, query: '', filter: 'all', selected: null }
      }
      return { ...state, view: action.view }
    case 'select-entry': {
      const { category, index, reference } = action.entry ?? {}
      const row = state.categories[category]?.[index]
      const valid = row && (!reference || row.reference === reference)
      return { ...state, selected: valid ? { category, index } : null }
    }
    case 'mark-accessed': {
      const entries = state.categories[action.category]
      if (!entries?.[action.index]) return state
      if (action.reference && entries[action.index].reference !== action.reference) return state
      const next = entries.map((entry, index) => index === action.index ? { ...entry, last_accessed: action.at } : entry)
      return { ...state, categories: { ...state.categories, [action.category]: next } }
    }
    case 'reset':
      return initialVaultState
    default:
      return state
  }
}
