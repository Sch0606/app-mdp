// Deux identités et des signatures produites par bootstrap_flow.rs.
// Le rôle privilégié du banc ne sert qu’à reproduire Auth et les aléas SQL.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { localDatabase } from './localDatabase.mjs'
import { installGateway } from './gatewaySchema.mjs'
import { gateway } from '../../supabase/functions/clave-gateway/gateway.js'

const { ml_kem768 } = createRequire(resolve('package.json'))('@noble/post-quantum/ml-kem.js')
const project = '01a2b39c-5985-74e8-9d0f-1a50a5f3d79c'
const [account, session, vault, data] = JSON.parse(await readFile(process.argv[2], 'utf8'))
const [, , , rival] = JSON.parse(await readFile(process.argv[3], 'utf8'))
const [issue, proof, , retry] = data.map(s => JSON.parse(s))
const [otherIssue, otherProof] = rival.map(s => JSON.parse(s))
const claims = { sub: account, session_id: session, aal: 'aal2', is_anonymous: false, exp: 4102444800 }
const { db, close, connect } = await localDatabase(process.argv.includes('--postgres'))
const rows = async (q, args) => (await db.query(q, args)).rows
const send = async (body, identity = claims, client = db, intercept) => {
  const run = gateway({
    project, authenticate: () => identity, validateKem: key => ml_kem768.encapsulate(key).sharedSecret.fill(0),
    connect: () => ({ query: async (q, args) => {
      if (intercept) await intercept(q)
      return client.query(q, args)
    }, end: async () => {} }),
  })
  return run(new Request('https://local.invalid/clave-gateway', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }))
}
const expect = async (body, status, identity) => {
  const result = await send(body, identity)
  assert.equal(result.status, status)
  return result.json()
}
const count = async table => Number((await rows('select count(*) as n from clave_internal.' + table))[0].n)
const checkRoot = async n => {
  for (const table of ['device_heads', 'devices', 'device_entries', 'device_envelopes']) {
    assert.equal(await count(table), n, table)
  }
  assert.equal(await count('device_requests'), 0)
  assert.deepEqual(await rows('select * from public.clave_vaults'), [])
}

async function setup() {
  await installGateway(db, connect)
  await rows('insert into auth.users values ($1,$2),($3,null)', [account,
    JSON.stringify({ clave_device_v1: issue.commitment }), vault])
  await rows("insert into auth.sessions values ($1,$2,'aal2',null),($3,$3,'aal2',null)", [session, account, vault])
  await rows('update auth.users set raw_user_meta_data=$1', [JSON.stringify({ clave_device_v1: otherIssue.commitment })])
  assert.deepEqual(await rows("select owner_id, encode(commitment,'hex') as hash from clave_internal.device_origins"),
    [{ owner_id: account, hash: issue.commitment }])
  await expect(issue, 403, { ...claims, sub: vault, session_id: vault })
  await expect(issue, 403, { ...claims, aal: 'aal1' })
  await expect(otherIssue, 403)
  // Même une permission accidentelle sur une seule colonne doit bloquer
  // la passerelle avant l’émission d’un défi. Banc temporaire uniquement.
  await db.exec('grant update (nonce) on clave_internal.device_envelopes to clave_verifier')
  await expect(issue, 403)
  assert.equal(await count('origin_challenges'), 0)
  await db.exec('revoke update (nonce) on clave_internal.device_envelopes from clave_verifier')
  for (const table of ['device_challenges','origin_challenges']) {
    const editable = await rows(`select attname from pg_attribute where attrelid=$1::regclass
      and attnum>0 and has_column_privilege('clave_registry_writer',attrelid,attnum,'UPDATE') order by attname`,
    ['clave_internal.' + table])
    assert.deepEqual(editable.map(c => c.attname), ['deadline','nonce'])
  }
  const ticket = await expect(issue, 200)
  assert.notEqual(ticket.vault, vault)
  assert.ok(ticket.at > 0 && ticket.nonce)
  // Reproduire les valeurs publiques déjà signées par le banc Rust.
  await rows('update clave_internal.device_origins set vault_id=$1, registered_at=to_timestamp($2)',
    [vault, proof.data.entry.change.at])
  await rows('update clave_internal.origin_challenges set nonce=$1', [proof.nonce])
  await expect(otherProof, 403)
  await expect({ ...proof, signature: Array(64).fill(0) }, 403)
  await expect({ ...proof, actor: vault }, 403)
  await expect(proof, 403, { ...claims, sub: vault, session_id: vault })
  await expect({ ...proof, op: 'append' }, 400)
  await expect({ ...proof, owner_id: account }, 400)
  await expect({ ...proof, op: 'points', data: null, head: { ...proof.head, number: 1 } }, 400)
  await db.exec("update clave_internal.origin_challenges set deadline=now()-interval '1 second'")
  await expect(proof, 403)
  await db.exec("update clave_internal.origin_challenges set deadline=now()+interval '60 seconds'")
  // Échec de la dernière insertion, après les trois premières.
  await db.exec('alter table clave_internal.device_envelopes add constraint interruption check (false)')
  await expect(proof, 403)
  await checkRoot(0)
  assert.equal(await count('origin_challenges'), 1)
  await db.exec('alter table clave_internal.device_envelopes drop constraint interruption')
}

async function race() {
  if (!connect) return expect(proof, 200)
  const a = await connect()
  const b = await connect()
  const pid = (await b.query('select pg_backend_pid() as pid')).rows[0].pid
  let signal, release
  const arrived = new Promise(resolve => { signal = resolve })
  const waiting = new Promise(resolve => { release = resolve })
  const first = send(proof, claims, a, async q => {
    if (q === 'commit') { signal(); await waiting }
  })
  await Promise.race([first.then(() => assert.fail('Validation initiale refusée')), arrived])
  const second = send(proof, claims, b)
  // Autre installation, identité et signatures distinctes, même session.
  const challenger = await connect()
  assert.notEqual(otherProof.actor,proof.actor)
  const competing = send(otherProof, claims, challenger)
  try {
    let blocked = false
    for (let i = 0; i < 100 && !blocked; i++) {
      blocked = (await rows('select cardinality(pg_blocking_pids($1)) > 0 as blocked', [pid]))[0].blocked
      if (!blocked) await new Promise(ok => setTimeout(ok, 20))
    }
    assert.ok(blocked)
    await checkRoot(0)
  } finally { release() }
  assert.equal((await competing).status,403)
  assert.equal((await second).status, 403)
  const accepted = await first
  assert.equal(accepted.status, 200)
  return accepted.json()
}

try {
  await setup()
  const accepted = await race()
  assert.equal(accepted.number, 1)
  await checkRoot(1)
  await expect(proof, 403)
  assert.equal((await expect(issue, 200)).vault, vault)
  await rows('update clave_internal.origin_challenges set nonce=$1', [retry.nonce])
  assert.deepEqual(await expect(retry, 200), accepted)
  await expect(retry, 403)
  await checkRoot(1)
  const devices = await rows('select device_id,device_role,revoked_at from clave_internal.devices')
  assert.deepEqual(devices, [{ device_id: proof.actor, device_role: 'Admin', revoked_at: null }])
  for (const role of ['anon', 'authenticated', 'service_role', 'clave_verifier']) {
    await db.exec('set role ' + role)
    for (const table of ['device_origins','origin_challenges','device_heads','devices','device_entries','device_requests','device_envelopes']) {
      await assert.rejects(rows('select * from clave_internal.' + table), e => e.code === '42501')
    }
    if (role !== 'clave_verifier') {
      await assert.rejects(rows('select * from clave_internal.origin_ticket(null)'), e => e.code === '42501')
    }
    await db.exec('reset role')
  }
  await rows('delete from auth.users where id=$1', [account])
  await checkRoot(0)
  assert.equal(await count('device_origins'), 0)
  assert.equal(await count('origin_challenges'), 0)
  console.log('Origine immuable, signatures Rust, rollback, administrateur unique, rejeu, reprise et cascade vérifiés.',
    connect ? 'Concurrence vérifiée sur PostgreSQL 17.' : 'PGlite.')
} catch (error) {
  console.error(error.code, error.message.slice(0, 170), error.stack?.split('\n').filter(l => l.includes('bootstrap.mjs:')))
  process.exitCode = 1
} finally {
  await close()
}
