import test from 'node:test'
import assert from 'node:assert/strict'
import { errorMessage, unlockErrorMessage } from '../../src/lib/tauri.js'

test('errorMessage masque les erreurs natives Windows Hello annulees', () => {
  const raw = '[Decryption failed - failed to decrypt data: Error { code: HRESULT(0xFFFFFFFF), message: "" }]'

  assert.equal(errorMessage(raw, 'Authentification non confirmée.'), 'Authentification non confirmée.')
  assert.equal(errorMessage(new Error(raw), 'Authentification non confirmée.'), 'Authentification non confirmée.')
})

test('errorMessage extrait un message lisible depuis un objet erreur', () => {
  assert.equal(errorMessage({ message: 'Action annulée.' }), 'Action annulée.')
  assert.equal(errorMessage({ error: { message: 'Accès refusé.' } }), 'Accès refusé.')
})

test('le déverrouillage reconnaît le format natif de Windows Hello et le refus du coffre', () => {
  const raw = '[decryptionFailed] - Failed to decrypt data: Error { code: HRESULT(0xFFFFFFFF), message: "" }'
  assert.equal(errorMessage(raw, 'Échec.'), 'Échec.')
  for (const cause of [raw, new Error(raw), { error: { message: raw } }, 'Mot de passe incorrect ou fichier altéré.', 'Mot de passe maître incorrect.']) {
    assert.equal(unlockErrorMessage(cause), 'Mot de passe incorrect.')
  }
})

test('le déverrouillage conserve les délais, les annulations et les erreurs de lecture', () => {
  for (const message of ['Réessayez dans 30 secondes.', 'Authentification annulée.', 'Le coffre est indisponible.']) {
    assert.equal(unlockErrorMessage(message), message)
  }
})
