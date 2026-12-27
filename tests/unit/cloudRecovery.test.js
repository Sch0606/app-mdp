import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const read = file => readFile(new URL('../../' + file, import.meta.url), 'utf8')

test('le modèle local de récupération n’expose que le code Supabase et aucun lien', async () => {
  const template = await read('supabase/templates/recovery.html')
  assert.deepEqual(template.match(/{{[^}]+}}/g), ['{{ .Token }}'])
  assert.doesNotMatch(template, /href=|src=|ConfirmationURL|TokenHash|<script|<form/i)
  assert.match(template, /dans l’heure/)
  assert.match(template, /application d’authentification déjà associée/)
})

test('les commandes Cloud de récupération et de gestion MFA sont réservées à la fenêtre principale', async () => {
  const { permission } = JSON.parse(await read('src-tauri/permissions/clave.json'))
  const lib = await read('src-tauri/src/lib.rs')
  const views = await Promise.all(['CloudSecurity', 'CloudVerification'].map(name => read(`src/components/cloud/${name}.jsx`)))
  const commands = new Set(views.join('\n').match(/[a-z_]+_cloud\b/g))
  assert.equal(commands.size, 10)
  for (const command of commands) {
    const allowed = permission.filter(p => p.commands?.allow?.includes(command)).map(p => p.identifier)
    assert.deepEqual(allowed, ['coffre-principal'])
    assert.ok(lib.includes('async fn ' + command + '('))
    assert.ok(lib.slice(lib.indexOf('tauri::generate_handler!')).includes(command + ','))
  }
})
