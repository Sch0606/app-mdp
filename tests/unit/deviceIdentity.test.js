import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const read = file => readFile(new URL('../../src-tauri/' + file, import.meta.url), 'utf8')

test('les clés d’installation restent hors des commandes React et des transports Cloud', async () => {
  const app = await read('src/lib.rs')
  const commands = app.split('tauri::generate_handler![')[1].split(']')[0]
  assert.doesNotMatch(commands, /devices::|enroler|enveloppe|synchronis/)
  assert.equal(app.match(/cloud::devices::/g)?.length, 1)
  const open = app.split('fn signaler_activite(')[1].split('#[tauri::command]')[0]
  assert.match(open, /confirm_open[\s\S]*spawn_blocking[\s\S]*devices::prepare[\s\S]*active_session/)
  for (const file of ['mod', 'mfa', 'transport', 'mfa/devices', 'mfa/recovery']) {
    assert.doesNotMatch(await read('src/cloud/' + file + '.rs'), /cloud::devices|super::devices::(prepare|crypto|protocol|identity|registry)/)
  }
})

test('le protocole ne journalise pas de paquets et ne dépend ni du réseau ni des secrets du coffre', async () => {
  const entry = await read('src/cloud/devices.rs')
  assert.deepEqual(entry.match(/pub\(crate\) fn \w+/g), ['pub(crate) fn prepare'])
  for (const file of ['identity', 'crypto', 'protocol', 'registry', 'remote']) {
    const source = await read('src/cloud/devices/' + file + '.rs')
    assert.doesNotMatch(source, /(?:print(?:ln)?|dbg|trace|debug|info|warn|error)!\s*\(|tauri::|reqwest|transport::|std::net|vault_key|recovery_key|refresh_token|supabase/i)
  }
})
