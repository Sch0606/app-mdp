import test from 'node:test'
import assert from 'node:assert/strict'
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
