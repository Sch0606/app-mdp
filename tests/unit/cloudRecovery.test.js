import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const read = file => readFile(new URL('../../' + file, import.meta.url), 'utf8')

test('la compilation publiée exige Turnstile et la récupération par code', async () => {
  const workflow = await read('.github/workflows/release.yml')
  const build = await read('src-tauri/build.rs')
  assert.match(workflow, /CLAVE_TURNSTILE_SITE_KEY: \$\{\{ vars\.CLAVE_TURNSTILE_SITE_KEY \}\}/)
  assert.ok(build.includes('let cloud_release = std::env::var("PROFILE").as_deref() == Ok("release") && !key.is_empty()'))
  assert.ok(build.includes('if (cloud_release ||'))
  for (const flag of ['CLAVE_REQUIRE_CLOUD', 'CLAVE_CLOUD_RECOVERY_OTP']) {
    assert.ok(workflow.includes(flag + ': "1"'))
    assert.ok(build.includes('std::env::var("' + flag + '")'))
  }
})

test('la prochaine distribution ouvre le domaine dédié au portail Clave', async () => {
  const workflow = await read('.github/workflows/release.yml')
  const config = JSON.parse(await read('src/portail/wrangler.jsonc'))
  const native = await read('src-tauri/src/cloud/portal.rs')
  const browser = await read('src/lib/cloudPortal.js')
  assert.match(workflow, /^\s+CLAVE_PORTAIL_PUBLIC: "1"\s*$/m)
  assert.equal(config.workers_dev, false)
  assert.deepEqual(config.routes, [{ pattern: 'portail.clave.fr', custom_domain: true }])
  assert.ok(native.includes('option_env!("CLAVE_PORTAIL_PUBLIC") == Some("1")'))
  assert.ok(native.includes('"https://portail.clave.fr"'))
  assert.ok(browser.includes("'https://portail.clave.fr'"))
})

test('les quatre courriels Clave affichent un code unique sans ressource externe', async () => {
  for (const name of ['confirmation', 'email_change', 'recovery', 'magic_link']) {
    const html = await read('supabase/templates/' + name + '.html')
    assert.deepEqual(html.match(/{{[^}]+}}/g), name === 'email_change'
      ? ['{{ .NewEmail }}', '{{ .Token }}'] : ['{{ .Token }}'])
    assert.doesNotMatch(html, /href=|src=|<script|<form/i)
    assert.match(html, /Ne communiquez ce code à personne/)
  }
})

test('le modèle local de récupération n’expose que le code Supabase et aucun lien', async () => {
  const template = await read('supabase/templates/recovery.html')
  assert.deepEqual(template.match(/{{[^}]+}}/g), ['{{ .Token }}'])
  assert.doesNotMatch(template, /href=|src=|ConfirmationURL|TokenHash|<script|<form/i)
  assert.match(template, /dans l’heure/)
  assert.match(template, /application d’authentification déjà associée/)
})

test('le coffre ouvre le portail sans autoriser la saisie des identifiants par IPC', async () => {
  const { permission } = JSON.parse(await read('src-tauri/permissions/clave.json'))
  const lib = await read('src-tauri/src/lib.rs')
  const views = await Promise.all(['CloudAccount', 'CloudSecurity', 'CloudSetupKey', 'CloudVerification'].map(name => read(`src/components/cloud/${name}.jsx`)))
  views.push(await read('src/portail/PortalDevices.jsx'))
  const commands = new Set(views.join('\n').match(/[a-z_]+_cloud\b/g))
  const allowed = name => permission.filter(p => p.commands?.allow?.includes(name)).map(p => p.identifier)
  assert.deepEqual(allowed('ouvrir_portail_cloud'), ['coffre-principal'])
  assert.match(lib, /async fn ouvrir_portail_cloud[^}]+main_only\(window.label\(\)\)\?/)
  assert.doesNotMatch(views.join('\n'), /tauri\.invoke|__TAURI__/)
  const portal = await read('src-tauri/src/cloud/portal.rs')
  for (const command of commands) {
    if (command !== 'statut_cloud') {
      assert.deepEqual(allowed(command), [], command)
      assert.ok(!lib.includes('async fn ' + command + '('))
    }
    assert.ok(portal.includes(command.split('_').map(part => part[0].toUpperCase() + part.slice(1)).join('')), command)
  }
})
