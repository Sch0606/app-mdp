import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const read = path => readFile(new URL('../../.github/' + path, import.meta.url), 'utf8')

test('la protection proposée pour main attend les quatre contrôles de la CI', async () => {
  const config = JSON.parse(await read('rulesets/main.json'))
  assert.deepEqual(config.conditions.ref_name.include, ['refs/heads/main'])
  const rules = new Map(config.rules.map(rule => [rule.type, rule.parameters]))
  for (const type of ['pull_request', 'deletion', 'non_fast_forward']) assert.ok(rules.has(type))
  const required = rules.get('required_status_checks')
  assert.equal(required.strict_required_status_checks_policy, true)
  const ci = await read('workflows/ci.yml')
  const jobs = [...ci.matchAll(/^    name: (.+)$/gm)].map(match => match[1]).sort()
  assert.equal(jobs.length, 4)
  assert.deepEqual(required.required_status_checks.map(check => check.context).sort(), jobs)
  assert.match(ci, /workflow_call:/)
  assert.match(ci, /pnpm run test:sql/)
})

test('la promotion d’une version dépend des tests et des vérifications de signature', async () => {
  const release = await read('workflows/release.yml')
  assert.ok(release.includes('uses: ./.github/workflows/ci.yml'))
  assert.ok(release.includes("needs.checks.result == 'success'"))
  assert.ok(release.includes("needs.build.result == 'success'"))
  assert.ok(release.includes("vars.CLAVE_SIGN_INSTALLERS == '1'"))
  for (const command of ['Get-AuthenticodeSignature', 'codesign --verify', 'stapler validate', 'spctl --assess']) {
    assert.ok(release.includes(command))
    assert.ok(release.indexOf(command) < release.indexOf('  verify-updater:'))
  }
  assert.ok(release.includes('windows-x86_64 darwin-x86_64 darwin-aarch64'))
})
