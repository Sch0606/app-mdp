import test from 'node:test'
import assert from 'node:assert/strict'
import { demoPortal } from '../../src/dev/demoPortal.js'
import { installDemoTauri } from '../../src/dev/demoTauri.js'

test('la démo du bouton démarre associée, regroupe les écritures et respecte la pause', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  globalThis.window = {}
  t.after(() => { delete globalThis.window })
  installDemoTauri({ linked: true })
  const { core: { invoke }, event } = window.__TAURI__
  const sync = async operation => (await invoke('gerer_ordinateurs_cloud', { operation })).coffre
  const changes = []
  for (const name of ['auto-cloud', 'rapport-cloud']) {
    await event.listen(name, ({ payload }) => changes.push(payload.etat ?? payload))
  }
  assert.equal((await invoke('auth_status')).unlocked, true)
  assert.equal(await invoke('statut_cloud', { synchronisation: true }), 'pret')
  const connected = await sync('connecter')
  assert.equal(connected.etat, 'termine')
  assert.equal(connected.invitation, undefined)
  assert.equal(connected.liaison, undefined)
  const favorite = value => invoke('definir_favori', { categorie: 'Perso', index: 0, favorite: value })
  await favorite(false)
  await favorite(true)
  t.mock.timers.tick(1000)
  assert.deepEqual(changes, [true, true, false, 'termine'])
  changes.length = 0
  await favorite(false)
  assert.equal((await sync('suspendre')).suspendu, true)
  await favorite(true)
  t.mock.timers.tick(1000)
  assert.deepEqual(changes, [true, false])
  assert.equal((await sync('reactiver')).etat, 'termine')
  await favorite(false)
  await invoke('lock')
  t.mock.timers.tick(1000)
  assert.deepEqual(changes, [true, false, true, false])
})

test('la démo restaure les accès compatibles sans exposer de secrets dans la liste des dates', async t => {
  globalThis.window = {}
  t.after(() => { delete globalThis.window })
  installDemoTauri({ linked: true })
  const { invoke } = window.__TAURI__.core
  const sync = async operation => (await invoke('gerer_ordinateurs_cloud', { operation })).coffre
  const { points, etat } = await sync('sauvegardes')
  assert.equal(etat, 'sauvegardes')
  assert.ok(points[0].day_utc > points[1].day_utc)
  assert.deepEqual(Object.keys(points[0]), ['day_utc'])
  assert.equal((await sync({ restaurer_point: points[0] })).etat, 'restaure')
  assert.equal((await sync({ restaurer_point: points[0] })).etat, 'identique')
  assert.equal((await sync({ restaurer_point: {} })).etat, 'ancienne')
})

test('le portail de démo conserve les rôles entre ouvertures et sépare les essais', async t => {
  const values = new Map()
  globalThis.localStorage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) }
  t.mock.method(globalThis, 'BroadcastChannel', function () { return { postMessage() {} } })
  t.after(() => { delete globalThis.localStorage })
  const open = id => demoPortal(new URLSearchParams({ demo: id, connected: '1' }))
  const list = async id => (await open(id)('lister_ordinateurs_cloud')).ordinateurs.liste
  const change = decision => open('a')('modifier_ordinateur_cloud', { cible: 'mac', decision })
  await change('promouvoir')
  assert.equal((await list('a'))[1].principal, true)
  assert.equal((await list('b'))[1].principal, false)
  await change('retrograder')
  assert.equal((await list('a'))[1].principal, false)
  await change('revoquer')
  assert.equal((await list('a')).length, 1)
  await assert.rejects(change('promouvoir'))
  const invoke = demoPortal(new URLSearchParams({ demo: 'c' }))
  assert.equal(await invoke('demander_recuperation_cloud'), 'code_recuperation')
  await assert.rejects(invoke('verifier_recuperation_cloud', { code: '000000' }))
  const result = await invoke('verifier_recuperation_cloud', { code: '123456' })
  assert.equal(result.totp_recuperation[0].id, 'demo')
  assert.equal(await invoke('verifier_totp_cloud', { facteur: 'demo', code: '123456' }), 'nouveau_mot_de_passe')
  assert.equal(await invoke('reinitialiser_mot_de_passe_cloud'), 'mot_de_passe_modifie')
  await assert.rejects(invoke('reinitialiser_mot_de_passe_cloud'))
})

test('la démo du nouvel ordinateur demande le code localement, sans autre coffre ouvert', async t => {
  globalThis.window = {}
  t.after(() => { delete globalThis.window })
  installDemoTauri({ sync: true })
  const { invoke } = window.__TAURI__.core
  const sync = async operation => (await invoke('gerer_ordinateurs_cloud', { operation })).coffre
  const before = await sync('connecter')
  assert.equal(before.liaison.phase, 'validation')
  assert.equal(before.actif, false)
  assert.equal(before.admin, false)
  await assert.rejects(sync({ valider_association: { code: '000000' } }), /incorrect/)
  const done = await sync({ valider_association: { code: '000042' } })
  assert.equal(done.etat, 'termine')
  assert.equal(done.actif, true)
  assert.equal(done.admin, false)
  assert.equal((await sync('connecter')).liaison, undefined)
})
