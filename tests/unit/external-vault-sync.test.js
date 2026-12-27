import test from 'node:test'
import assert from 'node:assert/strict'
import { refreshVaultFromExternalChange } from '../../src/lib/externalVaultSync.js'
import { initialVaultState, vaultReducer } from '../../src/state/vaultReducer.js'

test('un retrait avant la sélection ne reporte ni la fiche ni une consultation tardive sur sa voisine', async () => {
  const rows = ['a', 'b', 'c'].map(reference => ({ reference }))
  let state = { ...initialVaultState, categories: { Perso: rows }, selected: { category: 'Perso', index: 1 } }
  await refreshVaultFromExternalChange({
    phase: 'unlocked',
    invoke: async () => ({ categories: { Perso: rows.slice(1) }, tags: [] }),
    dispatch: action => { state = vaultReducer(state, action) },
  })
  assert.notEqual(state.selected?.index, 1)
  const late = vaultReducer(state, { type: 'mark-accessed', category: 'Perso', index: 1, reference: 'b', at: 5 })
  assert.equal(late.categories.Perso[1].last_accessed, undefined)
  assert.equal(vaultReducer(state, { type: 'select-entry', entry: { category: 'Perso', index: 1, reference: 'b' } }).selected, null)
})

test('la sélection suit son identifiant de session malgré le changement de position et de version', () => {
  const selected = { category: 'Perso', index: 1 }
  const initial = { ...initialVaultState, selected, categories: { Perso: [{}, { identity: 'b', reference: 'v1' }] } }
  const reload = rows => vaultReducer(initial, { type: 'load', categories: { Perso: rows } }).selected
  assert.deepEqual(reload([{ identity: 'b', reference: 'v2' }, { identity: 'c' }]), { category: 'Perso', index: 0 })
  assert.equal(reload([{}, { identity: 'c' }]), null)
  assert.equal(reload([{ identity: 'b' }, { identity: 'b' }]), null)
})

test('recharge le coffre déverrouillé après un enregistrement externe', async () => {
  const calls = []
  const categories = {
    Personnel: [{ nom: 'Epic Games', site: 'https://www.epicgames.com', identifiant: 'joueur' }],
  }
  const tags = ['jeux']
  const tagColors = { jeux: 'purple' }

  const refreshed = await refreshVaultFromExternalChange({
    phase: 'unlocked',
    invoke: async (command) => {
      calls.push(['invoke', command])
      return { categories, tags, tagColors }
    },
    dispatch: (action) => calls.push(['dispatch', action]),
  })

  assert.equal(refreshed, true)
  assert.deepEqual(calls, [
    ['invoke', 'charger'],
    ['dispatch', { type: 'load', categories, tags, tagColors }],
  ])
})

test('ne tente pas de recharger un coffre verrouillé', async () => {
  let invoked = false
  let dispatched = false

  const refreshed = await refreshVaultFromExternalChange({
    phase: 'locked',
    invoke: async () => {
      invoked = true
      return {}
    },
    dispatch: () => { dispatched = true },
  })

  assert.equal(refreshed, false)
  assert.equal(invoked, false)
  assert.equal(dispatched, false)
})

test('un rechargement terminé après verrouillage ne restaure aucune donnée', async () => {
  const refreshed = await refreshVaultFromExternalChange({
    phase: 'unlocked',
    invoke: async () => ({ Test: [] }),
    isCurrent: () => false,
    dispatch: () => assert.fail('La session est terminée'),
  })
  assert.equal(refreshed, false)
})
