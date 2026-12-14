import test from 'node:test'
import assert from 'node:assert/strict'
import { invalidateSecrets, readField } from '../../src/lib/vaultSecrets.js'
import { tauri } from '../../src/lib/tauri.js'

test('une nouvelle session refuse une réponse encore en transit au verrouillage', async t => {
  const entry = { category: 'Pro', index: 1, reference: 'session-A', email: 'test@example.org' }
  const pending = Promise.withResolvers()
  const invoke = t.mock.method(tauri, 'invoke', () => pending.promise)
  const reply = readField('consulter_mot_de_passe', entry)
  assert.deepEqual(invoke.mock.calls[0].arguments, [
    'consulter_mot_de_passe', { cible: { categorie: 'Pro', index: 1, reference: 'session-A' } },
  ])
  invalidateSecrets()
  pending.resolve('secret fictif')
  await assert.rejects(reply, /verrouillé/)
  invoke.mock.mockImplementation(() => Promise.resolve('note synthétique'))
  assert.equal(await readField('consulter_notes', { ...entry, reference: 'session-B' }), 'note synthétique')
})
