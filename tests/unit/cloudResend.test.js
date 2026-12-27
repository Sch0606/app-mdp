import test from 'node:test'
import assert from 'node:assert/strict'
import { remainingResendSeconds, startResendDelay } from '../../src/lib/cloudResend.js'

test('le décompte ignore la casse et les espaces sans bloquer une autre adresse', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  startResendDelay('  Compte@EXAMPLE.invalid ')
  assert.equal(remainingResendSeconds('compte@example.invalid'), 60)
  assert.equal(remainingResendSeconds('autre@example.invalid'), 0)
  t.mock.timers.tick(59_999)
  assert.equal(remainingResendSeconds('compte@example.invalid'), 1)
  t.mock.timers.tick(1)
  assert.equal(remainingResendSeconds('compte@example.invalid'), 0)
})

test('la fin du premier décompte ne supprime pas une échéance plus récente', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] })
  const email = 'renvoi@example.invalid'
  startResendDelay(email)
  t.mock.timers.tick(45_000)
  startResendDelay(email)
  t.mock.timers.tick(15_000)
  assert.equal(remainingResendSeconds(email), 45)
  t.mock.timers.tick(45_000)
  assert.equal(remainingResendSeconds(email), 0)
})
