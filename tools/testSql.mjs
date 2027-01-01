// Base en mémoire uniquement. Les scénarios signés exigent des identités
// éphémères produites par le binaire Rust du même arbre de travail.
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmdirSync, unlinkSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const cwd = fileURLToPath(new URL('../', import.meta.url))
const env = { ...process.env }
for (const name of Object.keys(env)) {
  if (name.startsWith('CLAVE_TEST_') || name === 'CLAVE_SYNC_TEST') delete env[name]
}
const build = spawnSync('cargo', ['test', '--locked', '--manifest-path', 'src-tauri/Cargo.toml',
  '--lib', '--no-run', '--message-format=json-render-diagnostics'], {
  cwd, env, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'],
})
if (build.error) throw build.error
if (build.status !== 0) throw new Error('Échec de compilation des tests Rust.')
const binary = build.stdout.trim().split('\n').map(line => JSON.parse(line))
  .find(item => item.target?.name === 'clave_lib' && item.executable)?.executable
if (!binary) throw new Error('Binaire des tests Rust introuvable.')
const run = (file, args, extra = {}) => execFileSync(file, args, {
  cwd, stdio: 'inherit', env: { ...env, ...extra },
})
const sql = (name, ...args) => run(process.execPath, ['tests/sql/' + name + '.mjs', ...args])
const rust = (name, extra) => run(binary, ['--exact', 'cloud::devices::tests::' + name], extra)
const dir = mkdtempSync(join(tmpdir(), 'clave-sql-'))
const files = ['initial.json', 'rival.json', 'vecteur.json', 'preuve.json', 'point.bin'].map(name => join(dir, name))
const [initial, rival, vector, challenge, point] = files
try {
  for (const name of ['verify', 'profilePhoto', 'pairing', 'emailSync', 'sync']) sql(name)
  run(binary, ['--exact', 'store::causal::tests::archive::restoration_advances_the_clock_and_preserves_history_and_removals'],
    { CLAVE_TEST_POINT: point })
  for (const path of [initial, rival]) {
    rust('bootstrap_flow::signup_and_resume_only_after_signed_ack', { CLAVE_TEST_BOOTSTRAP: path })
  }
  rust('remote_registry::verify_public_transitions_and_reject_substitutions',
    { CLAVE_TEST_PUBLIC_VECTOR: vector, CLAVE_TEST_CHALLENGE: challenge })
  sql('registry', vector)
  sql('transactionsAudit', vector)
  sql('bootstrap', initial, rival)
  sql('challengeAudit', initial, vector)
  sql('phase332', vector, challenge, point)
  for (const pairing of ['0', '1']) {
    rust('sync_flow::two_profiles_race_offline_and_lost_commit',
      { CLAVE_TEST_DESKTOP_SQL: 'pglite', CLAVE_TEST_PAIRING: pairing })
  }
} finally {
  for (const path of files) if (existsSync(path)) unlinkSync(path)
  rmdirSync(dir)
}
