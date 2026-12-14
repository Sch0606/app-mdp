import assert from 'node:assert/strict'
import test from 'node:test'
import { updateErrorMessage } from '../../src/lib/updates.js'

test('une coupure réseau n’est pas présentée comme « aucune mise à jour »', () => {
  const offline = updateErrorMessage(new Error('error sending request for url (https://github.com/x/releases/latest/download/latest.json)'))
  assert.match(offline, /injoignable/)
})

test('un manifeste absent signifie qu’aucune version n’est publiée', () => {
  assert.equal(updateErrorMessage('Could not fetch a valid release JSON from the remote'), 'Aucune mise à jour publiée pour le moment.')
  assert.equal(updateErrorMessage(new Error('404 Not Found')), 'Aucune mise à jour publiée pour le moment.')
})

test('les autres erreurs restent lisibles', () => {
  assert.equal(updateErrorMessage(new Error('Signature invalide.')), 'Signature invalide.')
  assert.match(updateErrorMessage(null), /indisponible/)
})
