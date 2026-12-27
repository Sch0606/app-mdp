import test from 'node:test'
import assert from 'node:assert/strict'
import { initialVaultState, loadSnapshot, vaultReducer } from '../../src/state/vaultReducer.js'

test('charge les categories et conserve une categorie active valide', () => {
  const state = vaultReducer(initialVaultState, {
    type: 'load',
    categories: { Perso: [], Travail: [{ plateforme: 'GitHub' }] },
  })

  assert.equal(state.activeCategory, 'Perso')
  assert.equal(state.categories.Travail.length, 1)
})

test('revient a la premiere categorie si la categorie active disparait', () => {
  const selected = { ...initialVaultState, categories: { Perso: [], Travail: [] }, activeCategory: 'Travail' }
  const state = vaultReducer(selected, { type: 'load', categories: { Perso: [] } })

  assert.equal(state.activeCategory, 'Perso')
})

test('met a jour navigation recherche et filtre sans modifier les entrees', () => {
  const source = { ...initialVaultState, categories: { Perso: [{ plateforme: 'GitHub' }] } }
  const selected = vaultReducer(source, { type: 'select-category', category: 'Perso' })
  const searched = vaultReducer(selected, { type: 'set-query', query: 'git' })
  const filtered = vaultReducer(searched, { type: 'set-filter', filter: 'favorites' })
  const viewed = vaultReducer(filtered, { type: 'set-view', view: 'history' })

  assert.equal(viewed.query, 'git')
  assert.equal(viewed.filter, 'favorites')
  assert.equal(viewed.view, 'history')
  assert.equal(viewed.categories.Perso[0].plateforme, 'GitHub')
})

test('reset efface toutes les donnees sensibles en memoire', () => {
  const state = vaultReducer({
    categories: { Perso: [{ plateforme: 'GitHub', mdp: 'secret' }] },
    activeCategory: 'Perso',
    query: 'git',
    filter: 'favorites',
    view: 'trash',
  }, { type: 'reset' })

  assert.deepEqual(state, initialVaultState)
})

test('la sélection d’un accès suit le coffre et se vide quand l’accès disparaît', () => {
  const loaded = vaultReducer(initialVaultState, { type: 'load', categories: { Perso: [{ plateforme: 'A' }, { plateforme: 'B' }] } })
  const selected = vaultReducer(loaded, { type: 'select-entry', entry: { category: 'Perso', index: 1 } })
  assert.deepEqual(selected.selected, { category: 'Perso', index: 1 })
  const shrunk = vaultReducer(selected, { type: 'load', categories: { Perso: [{ plateforme: 'A' }] } })
  assert.equal(shrunk.selected, null)
  const other = vaultReducer({ ...selected, categories: { Perso: [], Travail: [] } }, { type: 'select-category', category: 'Travail' })
  assert.equal(other.selected, null)
})

test('un accès consulté est daté localement pour le filtre Récents', () => {
  const loaded = vaultReducer(initialVaultState, { type: 'load', categories: { Perso: [{ plateforme: 'A', last_accessed: 0 }, { plateforme: 'B' }] } })
  const state = vaultReducer(loaded, { type: 'mark-accessed', category: 'Perso', index: 1, at: 1234 })
  assert.equal(state.categories.Perso[1].last_accessed, 1234)
  assert.equal(state.categories.Perso[0], loaded.categories.Perso[0])
  assert.equal(vaultReducer(state, { type: 'mark-accessed', category: 'Inconnue', index: 0, at: 1 }), state)
})

test('les favoris globaux conservent la catégorie réelle et écartent un accès retiré', () => {
  const categories = { Perso: [], Favoris: [{ favorite: true }] }
  const loaded = vaultReducer(initialVaultState, { type: 'load', categories })
  const global = vaultReducer({ ...loaded, query: 'perso', filter: 'recent' }, { type: 'set-view', view: 'favorites' })
  assert.equal(global.filter, 'all')
  assert.equal(global.query, '')
  const entry = { category: 'Favoris', index: 0 }
  const selected = vaultReducer(global, { type: 'select-entry', entry })
  assert.deepEqual(vaultReducer(selected, { type: 'load', categories }).selected, entry)
  assert.equal(vaultReducer(selected, { type: 'load', categories: { Perso: [], Favoris: [{ favorite: false }] } }).selected, null)
  const folder = vaultReducer(selected, { type: 'select-category', category: 'Favoris' })
  assert.equal(folder.activeCategory, 'Favoris')
  assert.equal(folder.view, 'access')
  assert.equal(folder.selected, null)
})

test('la dernière occurrence d’une étiquette se juge dans la section affichée', () => {
  const categories = { Perso: [{ favorite: true, tags: [] }], Travail: [{ tags: ['dev'] }] }
  const initial = { ...initialVaultState, filter: 'tag:dev', selected: { category: 'Perso', index: 0 } }
  const reload = view => vaultReducer({ ...initial, view }, { type: 'load', categories })
  assert.equal(reload('access').filter, 'all')
  assert.equal(reload('favorites').filter, 'all')
  assert.equal(reload('tags').filter, 'tag:dev')
  assert.equal(reload('tags').selected, null)
  const renamed = vaultReducer(reload('tags'), { type: 'replace-tag-filter', previous: 'dev', next: 'travail' })
  assert.equal(renamed.filter, 'tag:travail')
  assert.equal(vaultReducer(renamed, { type: 'load', categories }).filter, 'all')
})

test('charger et restaurer fournissent un instantané, une vue de catégories seule est refusée', () => {
  const categories = { Test: [{ reference: 'session-locale', has_password: true }] }
  const snapshot = { categories, tags: ['test'], tagColors: { test: 'green' } }
  for (const data of [snapshot, { ...snapshot, durable: true }]) {
    const vault = vaultReducer(initialVaultState, loadSnapshot(data))
    assert.equal(vault.categories.Test[0].reference, 'session-locale')
    assert.deepEqual(vault.tagColors, snapshot.tagColors)
  }
  assert.throws(() => loadSnapshot(categories), /Chargement du coffre impossible/)
})

test('les étiquettes sans accès ne disparaissent que sur suppression explicite ou verrouillage', () => {
  const categories = { Perso: [{ tags: ['dev'] }] }
  const opened = vaultReducer(initialVaultState, loadSnapshot({ categories, tags: ['dev', 'voyage'] }))
  const directory = vaultReducer(opened, { type: 'set-view', view: 'tags' })
  const selected = vaultReducer(directory, { type: 'tag-created', name: 'famille' })
  const tagColors = { famille: 'blue' }
  const created = vaultReducer(selected, loadSnapshot({ categories, tags: [...opened.tags, 'famille'], tagColors }))
  const afterEdit = vaultReducer(created, { type: 'load', categories: { Perso: [] } })
  assert.deepEqual(afterEdit.tags, ['dev', 'voyage', 'famille'])
  assert.deepEqual(afterEdit.tagColors, tagColors)
  assert.deepEqual(vaultReducer(afterEdit, { type: 'reset' }).tagColors, {})
  assert.equal(afterEdit.filter, 'tag:famille')
  const afterDelete = vaultReducer(afterEdit, loadSnapshot({ categories, tags: ['dev', 'voyage'] }))
  assert.deepEqual(afterDelete.tags, ['dev', 'voyage'])
  assert.deepEqual(afterDelete.tagColors, {})
  assert.equal(afterDelete.filter, 'all')
  assert.deepEqual(vaultReducer(afterDelete, { type: 'reset' }).tags, [])
})
