import assert from 'node:assert/strict'
import test from 'node:test'
import { applyChoices, defaultChoices, readChoices } from '../../src/lib/welcome.js'

async function apply(choices, invoke, baseline) {
  const calls = []
  const results = {}
  await applyChoices({ ...defaultChoices, ...choices }, (id, result) => { results[id] = result }, { baseline, invoke: async (command, args) => {
    calls.push([command, args])
    return invoke?.(command)
  } })
  return { calls, results }
}

test('le remplissage reste désactivé sans choix explicite', async () => {
  const { calls, results } = await apply({})
  assert.deepEqual(calls, [
    ['set_desktop_autofill_enabled', { enabled: false }],
    ['set_autofill_enabled', { enabled: false }],
    ['definir_verrouillage_systeme', { onSessionLock: true, onSleep: true }],
    ['definir_protection_ecran', { enabled: true }],
  ])
  assert.deepEqual(results, { systemLock: { state: 'done' }, screenProtection: { state: 'done' } })
})

test('un refus n’empêche pas les réglages suivants', async () => {
  const { calls, results } = await apply({ desktop: true, extension: true }, command => {
    if (command === 'set_desktop_autofill_enabled') throw 'Remplissage indisponible.'
  })
  assert.equal(calls.length, 4)
  assert.deepEqual(results.desktop, { state: 'error', message: 'Remplissage indisponible.' })
  assert.deepEqual(results.extension, { state: 'install' })
})

test('signale l’autorisation macOS et l’échec d’une protection décochée', async () => {
  const { results } = await apply({ desktop: true, screenProtection: false }, command => {
    if (command === 'set_desktop_autofill_enabled') return { desktopNeedsPermission: true }
    if (command === 'definir_protection_ecran') throw 'Échec.'
  })
  assert.equal(results.desktop.state, 'permission')
  assert.equal(results.screenProtection.state, 'error')
})

test('une extension déjà reliée n’est plus à installer', async () => {
  const { results } = await apply({ extension: true }, command =>
    command === 'set_autofill_enabled' ? { extensionConnected: true } : undefined)
  assert.equal(results.extension.state, 'done')
})

test('une reprise part des réglages en place et ne touche pas à ceux restés désactivés', async () => {
  const baseline = await readChoices(async command => {
    if (command === 'autofill_status') return { enabled: true, desktopEnabled: false }
    if (command === 'verrouillage_systeme_status') return { onSessionLock: true, onSleep: false }
    throw 'Indisponible.'
  })
  assert.deepEqual(baseline, { desktop: false, extension: true, systemLock: false, screenProtection: false })
  const { calls } = await apply({ ...baseline, extension: false }, null, baseline)
  assert.deepEqual(calls, [['set_autofill_enabled', { enabled: false }]])
})
