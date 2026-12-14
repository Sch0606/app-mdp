import test from 'node:test'
import assert from 'node:assert/strict'

import { isNightTime, msUntilNextSwitch, resolveDarkMode } from '../../src/lib/theme.js'

const at = (hour, minute = 0) => new Date(2026, 11, 14, hour, minute)

test('isNightTime suit les heures de jour et de nuit', () => {
  assert.equal(isNightTime(at(6, 59)), true)
  assert.equal(isNightTime(at(7)), false)
  assert.equal(isNightTime(at(18, 59)), false)
  assert.equal(isNightTime(at(19)), true)
  assert.equal(isNightTime(at(23, 30)), true)
})

test('resolveDarkMode garde le choix manuel hors mode automatique', () => {
  assert.equal(resolveDarkMode({ autoTheme: false, darkMode: true }, at(12)), true)
  assert.equal(resolveDarkMode({ autoTheme: false, darkMode: false }, at(22)), false)
  assert.equal(resolveDarkMode({ autoTheme: true, darkMode: true }, at(12)), false)
  assert.equal(resolveDarkMode({ autoTheme: true, darkMode: false }, at(22)), true)
})

test('msUntilNextSwitch vise le prochain basculement', () => {
  assert.equal(msUntilNextSwitch(at(6, 30)), 30 * 60_000)
  assert.equal(msUntilNextSwitch(at(18)), 60 * 60_000)
  assert.equal(msUntilNextSwitch(at(23)), 8 * 60 * 60_000)
})
