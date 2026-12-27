import test from 'node:test'
import assert from 'node:assert/strict'
import { invalidateSecrets, readField, readTotpPreviews } from '../../src/lib/vaultSecrets.js'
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

test('la lecture groupée des codes transmet uniquement les cibles et expire au verrouillage', async t => {
  const pending = Promise.withResolvers()
  const invoke = t.mock.method(tauri, 'invoke', () => pending.promise)
  const reply = readTotpPreviews([0, 1].map(index => ({ category: 'Pro', index, reference: String(index), email: 'test@example.org' })))
  assert.deepEqual(invoke.mock.calls[0].arguments, ['generer_codes_totp', { cibles: [
    { categorie: 'Pro', index: 0, reference: '0' },
    { categorie: 'Pro', index: 1, reference: '1' },
  ] }])
  invalidateSecrets()
  pending.resolve([{ code: '000001' }, { code: '000002' }])
  await assert.rejects(reply, /verrouillé/)
})
