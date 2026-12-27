import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8')
const { scripts } = JSON.parse(read('package.json'))

test('pnpm tauri active la récupération Cloud uniquement pour dev', () => {
  const [node, script] = scripts.tauri.split(' ')
  assert.equal(node, 'node')
  const launcher = read(script)
  for (const command of ['dev', 'build']) {
    const process = { argv: [node, script, command], env: {} }
    let env
    runInNewContext(launcher, {
      process,
      require(name) {
        assert.equal(name, '@tauri-apps/cli/tauri.js')
        env = { ...process.env }
      },
    })
    assert.deepEqual(env, command === 'dev'
      ? { CLAVE_CLOUD_RECOVERY_OTP: '1', CLAVE_REQUIRE_CLOUD: '1' }
      : {})
  }
})
