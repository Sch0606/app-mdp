import test from 'node:test'
import assert from 'node:assert/strict'
import { cloudPasswordError } from '../../src/lib/cloudPassword.js'

test('le minimum Cloud compte les points de code sans normaliser ni retirer les espaces', () => {
  for (const value of ['🔐'.repeat(11), 'a'.repeat(11), ' '.repeat(12), '\u2003'.repeat(12)]) {
    assert.match(cloudPasswordError(value, true), /12 caractères/)
  }
  for (const value of ['🔐'.repeat(12), '  abcdefgh  ', 'e\u0301'.repeat(6)]) {
    assert.equal(cloudPasswordError(value, true), '')
  }
})

test('les nouvelles inscriptions sont limitées à 72 octets UTF-8 sans troncature', () => {
  for (const value of ['a'.repeat(72), 'é'.repeat(36), '🔐'.repeat(18)]) {
    assert.equal(cloudPasswordError(value, true), '')
    assert.match(cloudPasswordError(value + 'a', true), /72 octets/)
  }
})

test('la connexion préserve les anciens mots de passe et refuse les entrées altérées', () => {
  for (const value of [' court ', 'é'.repeat(37), 'a'.repeat(4096)]) {
    assert.equal(cloudPasswordError(value, false), '')
  }
  for (const value of ['', null, 123, {}, 'a'.repeat(4097), '\ud800'.repeat(12), 'sur\ndeux lignes']) {
    assert.ok(cloudPasswordError(value, false))
    assert.ok(cloudPasswordError(value, true))
  }
})
