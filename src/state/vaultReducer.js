export const initialVaultState = Object.freeze({
  categories: { Perso: [] },
  activeCategory: 'Perso',
  query: '',
  filter: 'all',
  view: 'access',
  // Accès affiché dans la fiche de droite : { category, index } ou null.
  selected: null,
})

export function vaultReducer(state, action) {
  switch (action.type) {
    case 'load': {
      const categories = action.categories && Object.keys(action.categories).length
        ? action.categories
        : { Perso: [] }
      const activeCategory = Object.hasOwn(categories, state.activeCategory)
        ? state.activeCategory
        : Object.keys(categories)[0]
      const selected = state.selected
        && activeCategory === state.selected.category
        && categories[state.selected.category]?.[state.selected.index]
        ? state.selected
        : null
      return { ...state, categories, activeCategory, selected }
    }
    case 'select-category':
      return Object.hasOwn(state.categories, action.category)
        ? { ...state, activeCategory: action.category, view: 'access', query: '', filter: 'all', selected: null }
        : state
    case 'set-query':
      return { ...state, query: action.query }
    case 'set-filter':
      return { ...state, filter: action.filter }
    case 'set-view':
      return { ...state, view: action.view }
    case 'select-entry':
      return { ...state, selected: action.entry ? { category: action.entry.category, index: action.entry.index } : null }
    case 'mark-accessed': {
      const entries = state.categories[action.category]
      if (!entries?.[action.index]) return state
      const next = entries.map((entry, index) => index === action.index ? { ...entry, last_accessed: action.at } : entry)
      return { ...state, categories: { ...state.categories, [action.category]: next } }
    }
    case 'reset':
      return initialVaultState
    default:
      return state
  }
}
