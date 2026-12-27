// À lancer depuis le dossier temporaire de test. Aucune URL ni session réelle.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { localDatabase } from './localDatabase.mjs'
import * as migrations from './migrations.mjs'
import { publicVector, uuid, head } from './publicVector.mjs'

const file = name => readFile(new URL(name, import.meta.url), 'utf8')
const vector = await publicVector(process.argv[2])
const { scope, root, candidate, packets } = vector
const [initial, request, approval, rotation] = packets
const [project, owner, vault, admin, other] = [scope.project, scope.account, scope.vault, root.id, candidate.id].map(uuid)
const fill = (n, v) => Array(n).fill(v)
const accountB = uuid(fill(16, 7))
const vaultB = uuid(fill(16, 8))
const denied = (promise, code = 'P0001') => assert.rejects(promise, error => error.code === code)
const { db, close, connect } = await localDatabase(process.argv.includes('--postgres'))
const rows = async (sql, args) => (await db.query(sql, args)).rows
const as = async (client, role, sub = owner, anonymous = false) => {
  await client.exec('reset role; set role ' + role)
  await client.query("select set_config('request.jwt.claims', $1, false)", [
    JSON.stringify({ sub, is_anonymous: anonymous }),
  ])
}
const history = (id = vault, p = project) => rows('select * from clave_internal.registry_history($1,$2)', [p, id])
const batch = (actor, hash, id = vault) => rows(
  'select * from clave_internal.registry_batch($1,$2,$3,$4)', [project, id, actor, hash])
const append = (packet, client = db, id = vault, actor = uuid(packet.entry.change.actor)) =>
  client.query('select clave_internal.registry_append($1,$2,$3,$4,$5,$6) as seq',
    [project, id, actor, packet.hash, JSON.stringify(packet.entry),
      packet.envelopes ? JSON.stringify(packet.envelopes) : null])

// L’amorçage n’est permis que dans la fixture. Deuxième compte synthétique
// servant uniquement à éprouver les droits et les frontières de périmètre.
async function seed(account, id) {
  const { entry, hash, envelopes: [[, env]] } = initial
  await db.query('insert into auth.users values ($1)', [account])
  await db.query("insert into public.clave_vaults values ($1,1,decode('01','hex'))", [account])
  await db.query(`insert into clave_internal.device_heads
    (owner_id,project_id,vault_id,seq,head_hash,epoch,distribution_seq) values ($1,$2,$3,1,$4,1,1)`,
  [account, project, id, hash])
  await db.query(`insert into clave_internal.devices
    (owner_id,vault_id,device_id,signing,receiving,display_name,platform,authorized_at,device_role,first_epoch)
    values ($1,$2,$3,$4,$5,'A','windows',now(),'Admin',1)`,
  [account, id, admin, Buffer.from(root.signing), Buffer.from(root.receiving)])
  await db.query(`insert into clave_internal.device_entries
    (owner_id,vault_id,seq,head_hash,actor,action,epoch,signed_at,entry)
    values ($1,$2,1,$3,$4,'Create',1,$5,$6)`, [account, id, hash, admin, entry.change.at, JSON.stringify(entry)])
  await db.query(`insert into clave_internal.device_envelopes
    values ($1,$2,$3,1,$4,$5,$6)`, [account, id, admin, ...[env.kem, env.nonce, env.ciphertext].map(v => Buffer.from(v))])
}

async function privileges() {
  const tables = ['device_heads', 'devices', 'device_entries', 'device_requests', 'device_envelopes']
  const defs = await rows(`select p.prosecdef, r.rolname, r.rolbypassrls, r.rolcanlogin,
    has_function_privilege('authenticated', p.oid, 'execute') as exposed
    from pg_proc p join pg_roles r on r.oid = p.proowner
    where p.pronamespace = 'clave_internal'::regnamespace and p.proname like 'registry_%'`)
  assert.equal(defs.length, 3)
  for (const fn of defs) {
    assert.ok(fn.prosecdef && fn.rolname === 'clave_registry_writer')
    assert.ok(!fn.rolbypassrls && !fn.rolcanlogin && !fn.exposed)
  }
  for (const role of ['anon', 'authenticated', 'service_role', 'clave_verifier']) {
    await as(db, role)
    for (const table of tables) await denied(rows('select * from clave_internal.' + table), '42501')
    if (role === 'authenticated') {
      assert.deepEqual(await rows('select owner_id from public.clave_vaults'), [{ owner_id: owner }])
    } else await denied(rows('select * from public.clave_vaults'), '42501')
    await denied(rows("update clave_internal.devices set device_role = 'Admin'"), '42501')
    if (role !== 'clave_verifier') {
      await denied(history(), '42501')
      await denied(append(request), '42501')
      await denied(batch(admin, initial.hash), '42501')
    }
  }
  await as(db, 'authenticated')
  await db.exec("set realtime.topic = 'clave:" + owner + "'")
  assert.deepEqual(await rows('select topic from realtime.messages'), [{ topic: 'clave:' + owner }])
  // Simuler un GRANT accidentel. La RLS doit encore interdire lecture, jointure
  // et modification. La transaction est ensuite entièrement annulée.
  await db.exec(`reset role; begin;
    grant usage on schema clave_internal to authenticated;
    grant select, insert, update on all tables in schema clave_internal to authenticated;
    grant select on public.clave_vaults to authenticated; set local role authenticated`)
  assert.deepEqual(await rows('select owner_id from public.clave_vaults'), [{ owner_id: owner }])
  for (const table of tables) assert.equal((await rows('select * from clave_internal.' + table)).length, 0)
  assert.equal((await rows(`select * from clave_internal.devices join clave_internal.device_envelopes
    using (owner_id,vault_id)`)).length, 0)
  assert.equal((await rows("update clave_internal.devices set device_role = 'Admin' returning 1")).length, 0)
  await denied(rows(`insert into clave_internal.device_heads
    values (gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),1,1,sha256('a'),1,1)`), '42501')
  await db.exec('rollback')
  await as(db, 'clave_verifier', owner, true)
  assert.equal((await history()).length, 0)
  await denied(append(request))
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ sub: owner })])
  assert.equal((await history()).length, 0)
  await as(db, 'clave_verifier', accountB)
  assert.equal((await history()).length, 0)
  assert.equal((await history(vaultB)).length, 1)
  await denied(append(request))
  await denied(batch(admin, initial.hash))
  await as(db, 'clave_verifier')
  assert.equal((await history(vaultB)).length, 0)
  assert.equal((await history(vault, vaultB)).length, 0)
  await denied(append(request, db, vaultB))
  await denied(batch(admin, initial.hash, vaultB))
  await denied(append(request, db, vault, admin))
  await denied(batch(other, initial.hash))
}

// Entrées structurelles pour isoler les préconditions SQL après le point
// de confiance. Ces cas ne prétendent pas franchir le vérificateur de signature.
function synthetic(parent, actor, action, envelopes = null, epoch = 1) {
  const entry = {
    change: { parent: { number: parent.entry.change.parent.number + 1, hash: [...parent.hash] },
      at: parent.entry.change.at, actor, epoch, action },
    batch: envelopes ? fill(32, 11) : null, signature: fill(64, 12),
  }
  return { entry, hash: head(scope, entry), envelopes }
}

async function rollbackCases() {
  await db.exec('begin')
  await append(request)
  const refusal = synthetic(request, root.id, { Refuse: candidate.id })
  await append(refusal)
  assert.equal((await history()).at(-1).action, 'Refuse')
  await denied(batch(other, refusal.hash))
  await db.exec('rollback')
  await db.exec('begin')
  await append(request)
  await append(refusal)
  await denied(append(synthetic(refusal, candidate.id, request.entry.change.action)), '23505')
  await db.exec('rollback')
  const changed = structuredClone(request.entry.change.action)
  changed.Request.nonce[0] ^= 1
  changed.Request.profile.identity.receiving[0] ^= 1
  await db.exec('begin')
  await append(request)
  await append(refusal)
  await denied(append(synthetic(refusal, candidate.id, changed)))
  await db.exec('rollback')

  // Horloge serveur, expiration physique différée. Le candidat ne peut plus
  // être accepté même si la demande n’a pas encore été nettoyée.
  await db.exec('begin')
  await append(request)
  await db.exec(`reset role; update clave_internal.device_requests
    set created_at = now() - interval '301 seconds', expires_at = now() - interval '1 second';
    set role clave_verifier`)
  await denied(append(approval))
  await db.exec('rollback')
  assert.equal((await history()).length, 1)

  // Un membre n’a aucun pouvoir d’administration, même avec un lot bien formé.
  const member = structuredClone(request)
  member.entry.change.action.Request.profile.role = 'Member'
  member.hash = head(scope, member.entry)
  const grant = synthetic(member, root.id, approval.entry.change.action, approval.envelopes)
  await db.exec('begin')
  await append(member)
  await append(grant)
  await denied(append(synthetic(grant, candidate.id, { Revoke: root.id }, rotation.envelopes, 2)))
  await db.exec('rollback')
}

async function revoke() {
  const opposite = synthetic(approval, root.id, { Revoke: candidate.id }, initial.envelopes, 2)
  await db.exec('begin')
  await append(rotation)
  assert.equal((await batch(other, rotation.hash)).length, 1)
  await db.exec('rollback')
  assert.equal((await batch(admin, approval.hash)).length, 2)
  assert.equal((await history()).length, 3)
  if (connect) {
    const second = await connect()
    await as(second, 'clave_verifier')
    const pid = (await second.query('select pg_backend_pid() as pid')).rows[0].pid
    await db.exec('begin')
    await append(rotation)
    const result = append(opposite, second).then(() => 'acceptée', e => e.code)
    try {
      let waiting = false
      for (let i = 0; i < 80 && !waiting; i++) {
        waiting = (await rows('select pg_backend_pid() = any(pg_blocking_pids($1)) as waiting', [pid]))[0].waiting
        if (!waiting) await new Promise(resolve => setTimeout(resolve, 20))
      }
      assert.ok(waiting, 'La deuxième révocation doit attendre la première')
      await db.exec('commit')
    } catch (error) {
      await db.exec('rollback')
      throw error
    }
    assert.equal(await result, 'P0001')
    console.log('Deux sessions PostgreSQL, attente constatée puis deuxième révocation refusée.')
  } else {
    await append(rotation)
    await denied(append(opposite))
  }
  await denied(append(rotation))
  await denied(append(request))
  await denied(append(synthetic(rotation, root.id, { Rename: 'Retour' }, null, 2)))
  await denied(append(synthetic(rotation, root.id, request.entry.change.action, null, 2)))
  await denied(batch(admin, rotation.hash))
  await denied(batch(other, approval.hash))
  const remaining = await batch(other, rotation.hash)
  assert.equal(remaining.length, 1)
  assert.equal(remaining[0].recipient, other)
  assert.ok(Buffer.from(remaining[0].ciphertext).equals(Buffer.from(rotation.envelopes[0][1].ciphertext)))
  const log = await history()
  assert.deepEqual(log.map(row => row.action), ['Create', 'Request', 'Grant', 'Revoke'])
  assert.deepEqual(log.map(row => Number(row.epoch)), [1, 1, 1, 2])
  assert.deepEqual(log.map(row => row.entry), packets.map(p => p.entry))
}

try {
  console.log('PostgreSQL', (await rows('show server_version'))[0].server_version,
    connect ? 'natif' : 'PGlite', '— signatures Rust et empreintes des lots vérifiées')
  await db.exec(await file('./hosted.sql'))
  for (const migration of [migrations.vault, migrations.devices, migrations.transactions]) {
    await db.exec('begin;\n' + await migrations.sql(migration) + '\ncommit;')
  }
  await seed(owner, vault)
  await seed(accountB, vaultB)
  await privileges()
  await rollbackCases()
  const unexpected = structuredClone(request)
  unexpected.entry.change.action.Request.profile.vault_plaintext = 'temoin-injection-33a'
  await denied(append(unexpected))
  const spoofed = structuredClone(request)
  spoofed.entry.signature_valid = true
  await denied(append(spoofed))
  await append(request)
  await denied(append(request))
  await denied(batch(other, request.hash))
  const incorrect = structuredClone(approval)
  incorrect.envelopes[1][1].ciphertext.pop()
  await denied(append(incorrect))
  assert.equal((await batch(admin, request.hash)).length, 1)
  const duplicate = structuredClone(approval)
  duplicate.envelopes[1] = duplicate.envelopes[0]
  await denied(append(duplicate))
  const leaked = structuredClone(approval)
  leaked.envelopes[0][1].sync_secret = 'temoin-injection-33a'
  await denied(append(leaked))
  await append(approval)
  await denied(append(approval))
  assert.equal((await batch(other, approval.hash)).length, 2)
  await denied(append(synthetic(approval, root.id, { Revoke: root.id }, rotation.envelopes, 2)))
  await denied(append(synthetic(approval, root.id, { Promote: candidate.id })))
  await denied(append(synthetic(approval, candidate.id, { Revoke: root.id }, rotation.envelopes, 1)))
  await revoke()
  const pending = structuredClone(request.entry.change.action)
  pending.Request.profile.identity = root
  pending.Request.nonce[0] ^= 1
  await denied(append(synthetic(rotation, root.id, pending, null, 2)))
  await append(synthetic(rotation, candidate.id, { Rename: 'Poste restant' }, null, 2))
  assert.equal((await history()).at(-1).action, 'Rename')
  await db.exec('reset role')
  assert.equal((await rows('select * from realtime.messages')).length, 2)
  assert.equal((await rows(`select * from clave_internal.devices where revoked_at is not null
    and device_role is null`)).length, 1)
  assert.equal((await rows(`select * from clave_internal.device_requests where decision = 'Grant'
    and decision_seq = 3`)).length, 1)
  assert.equal((await rows(`select * from information_schema.columns where table_schema = 'clave_internal'
    and column_name ~ '(password|private|totp|sync_secret|vault_key|plaintext|master)' `)).length, 0)
  for (const table of ['clave_internal.device_entries', 'clave_internal.device_envelopes',
    'public.clave_vaults', 'realtime.messages']) {
    const stored = await rows('select * from ' + table)
    assert.ok(!JSON.stringify(stored).includes('temoin-injection-33a'))
  }
  await db.query('delete from auth.users where id = $1', [owner])
  for (const table of ['devices', 'device_heads', 'device_requests', 'device_entries', 'device_envelopes']) {
    assert.equal((await rows('select * from clave_internal.' + table + ' where owner_id=$1', [owner])).length, 0)
  }
  assert.equal((await rows('select * from clave_internal.device_heads')).length, 1)
  console.log('Droits, isolation, enrôlement, transitions, lots, rejeu, rotation et annulation vérifiés.')
} catch (error) {
  // Ne pas afficher les paramètres SQL, les paquets ni les détails du pilote.
  console.error('Échec du banc local', error.code, error.routine, error.position,
    error.stack?.split('\n').filter(line => line.includes('registry.mjs:')).join('\n'))
  process.exitCode = 1
} finally {
  await close()
}
