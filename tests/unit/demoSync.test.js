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
  assert.equal((await sync('connecter')).etat, 'termine')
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
