// Depuis un répertoire temporaire contenant les dépendances du banc.
// Les seuls paramètres sont les trois vecteurs synthétiques produits par Rust.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { localDatabase } from './localDatabase.mjs'
import * as migrations from './migrations.mjs'
import { publicVector, uuid } from './publicVector.mjs'
import { gateway } from '../../supabase/functions/clave-gateway/gateway.js'
import { encode, transport } from '../../supabase/functions/clave-gateway/protocol.js'

const { ml_kem768 } = createRequire(resolve('package.json'))('@noble/post-quantum/ml-kem.js')
const file = path => readFile(new URL(path, import.meta.url), 'utf8')
const vector = await publicVector(process.argv[2])
const [challenge, signatures] = JSON.parse(await readFile(process.argv[3], 'utf8'))
const document = await readFile(process.argv[4])
const sha = data => createHash('sha256').update(data).digest('hex')
const { scope, root, candidate, packets } = vector
const [project, owner, vault, admin] = [scope.project, scope.account, scope.vault, root.id].map(uuid)
const other = uuid(Array(16).fill(7))
const session = '00000000-0000-4000-8000-000000000009'
const claims = { sub: owner, is_anonymous: false, aal: 'aal2', session_id: session, exp: 4102444800 }
const { db, close, connect } = await localDatabase(process.argv.includes('--postgres'))
const rows = async (q, args) => (await db.query(q, args)).rows
const one = async (q, args) => (await rows(q, args))[0]
const denied = promise => assert.rejects(promise, e => e.code === '42501')
const role = async (name, sub = owner, anonymous = false) => {
  await db.exec('reset role; set role ' + name)
  await rows("select set_config('request.jwt.claims',$1,false)",
    [JSON.stringify({ ...claims, sub, is_anonymous: anonymous })])
}

async function setup() {
  await db.exec(await file('./hosted.sql'))
  await db.exec(`create table auth.sessions(id uuid primary key,user_id uuid references auth.users on delete cascade,
    aal text, not_after timestamptz);
    grant usage on schema realtime,auth to anon;
    grant select,insert on realtime.messages to anon;`)
  for (const migration of [migrations.vault, migrations.devices, migrations.transactions, migrations.gateway, migrations.backups]) {
    await db.exec('begin;\n' + await migrations.sql(migration) + '\ncommit;')
  }
  await rows('insert into auth.users values ($1),($2)', [owner, other])
  await rows("insert into auth.sessions values ($1,$2,'aal2',null)", [session, owner])
  const { entry, hash, envelopes: [[, env]] } = packets[0]
  await rows('insert into clave_internal.device_heads values ($1,$2,$3,1,1,$4,1,1)', [owner, project, vault, hash])
  await rows(`insert into clave_internal.devices
    (owner_id,vault_id,device_id,signing,receiving,display_name,platform,authorized_at,device_role,first_epoch)
    values ($1,$2,$3,$4,$5,'A','windows',now(),'Admin',1)`,
  [owner, vault, admin, Buffer.from(root.signing), Buffer.from(root.receiving)])
  await rows(`insert into clave_internal.device_entries
    (owner_id,vault_id,seq,head_hash,actor,action,epoch,signed_at,entry)
    values ($1,$2,1,$3,$4,'Create',1,$5,$6)`, [owner, vault, hash, admin, entry.change.at, JSON.stringify(entry)])
  await rows('insert into clave_internal.device_envelopes values ($1,$2,$3,1,$4,$5,$6)',
    [owner, vault, admin, ...[env.kem, env.nonce, env.ciphertext].map(x => Buffer.from(x))])
  await rows('insert into public.clave_vaults values ($1,1,$2),($3,1,$4)', [owner, document, other, Buffer.of(1)])
  await rows('update public.clave_vaults set revision = 2 where owner_id=$1', [owner])
}

async function isolation() {
  // Ces politiques simulent un autre service permissif sur le même projet.
  await db.exec(`create policy unrelated on realtime.messages for all using (true) with check (true);
    set realtime.topic = 'clave:${owner}'`)
  for (const name of ['anon', 'authenticated', 'service_role', 'clave_verifier']) {
    await role(name)
    for (const table of ['device_heads', 'devices', 'device_entries', 'device_requests', 'device_envelopes',
      'device_challenges', 'vault_points', 'archive_failures']) {
      await denied(rows('select * from clave_internal.' + table))
      await denied(rows('delete from clave_internal.' + table))
    }
    await denied(rows('select * from clave_internal.archive_daily()'))
    await denied(rows('update public.clave_vaults set revision=3 where owner_id=$1', [other]))
    await denied(rows('delete from public.clave_vaults'))
    if (name !== 'clave_verifier') {
      await denied(rows('select * from clave_internal.issue_challenge($1,$2)', [project, vault]))
      await denied(rows('select * from clave_internal.read_points($1,$2,$3,$4,null)', [project, vault, admin, packets[0].hash]))
    }
    if (name !== 'authenticated') await denied(rows('select * from public.clave_vaults'))
  }
  await role('authenticated')
  assert.deepEqual(await rows('select owner_id from public.clave_vaults'), [{ owner_id: owner }])
  assert.equal((await rows('select * from public.clave_vaults where owner_id=$1', [other])).length, 0)
  const messages = () => rows('select * from realtime.messages order by payload')
  assert.deepEqual(await messages(), ['1','2'].map(revision => ({
    extension: 'broadcast', topic: 'clave:' + owner, private: true, event: 'vault_changed', payload: { revision },
  })))
  for (const table of ['public.clave_vaults', 'realtime.messages']) {
    assert.match(JSON.stringify(await rows('explain (costs off) select * from ' + table)), /InitPlan/)
  }
  await denied(rows("insert into realtime.messages values ('broadcast',$1,true,'vault_changed','{}')", ['clave:' + owner]))
  await rows("insert into realtime.messages values ('broadcast','autre',true,'autre','{}')")
  await denied(rows("delete from realtime.messages where topic='autre'"))
  await db.exec("reset role; delete from realtime.messages where topic='autre'")
  await role('authenticated', other)
  assert.deepEqual(await messages(), [])
  await role('authenticated', owner, true)
  assert.deepEqual(await messages(), [])
  assert.deepEqual(await rows('select * from public.clave_vaults'), [])
  await role('anon')
  assert.deepEqual(await messages(), [])
  await db.exec('reset role')
  await db.exec(`begin;
    grant insert,update,delete on public.clave_vaults to authenticated;
    create policy accidental on public.clave_vaults using (true) with check (true);
    grant usage on schema clave_internal to authenticated;
    grant select on all tables in schema clave_internal to authenticated`)
  await role('authenticated')
  assert.deepEqual(await rows('select owner_id from public.clave_vaults'), [{ owner_id: owner }])
  assert.deepEqual(await rows('update public.clave_vaults set revision=3 returning owner_id'), [])
  assert.deepEqual(await rows('delete from public.clave_vaults returning owner_id'), [])
  assert.deepEqual(await rows('select * from clave_internal.device_envelopes'), [])
  await denied(rows("insert into public.clave_vaults values (gen_random_uuid(),1,decode('01','hex'))"))
  await db.exec('rollback; reset role')
  await rows('update public.clave_vaults set revision=1 where owner_id=$1', [owner])
  console.log('RLS et déclencheur privé vérifiés avec deux comptes et une politique concurrente.')
}

async function archive() {
  const run = () => one('select * from clave_internal.archive_daily()')
  const points = () => rows(`select day_utc::text as day,verified_at is not null as ok,revision::text as rev,
    format,size_bytes,encode(digest,'hex') as digest,document from clave_internal.vault_points order by day_utc`)
  const today = (await one("select (now() at time zone 'UTC')::date::text as day")).day
  await db.exec("set time zone 'Pacific/Kiritimati'")
  // Le second compte n’a pas de registre. Son échec ne bloque pas le premier.
  assert.deepEqual(await run(), { saved: 1, failed: 1 })
  assert.equal((await points())[0].day, today)
  assert.equal((await one('select owner_id from clave_internal.archive_failures')).owner_id, other)
  await rows('delete from auth.users where id=$1', [other])
  const rerun = async () => assert.deepEqual(await run(), { saved: 0, failed: 0 })
  await rerun()
  const age = async days => {
    // Vieillir les fixtures, sans introduire d’horloge injectable dans la fonction.
    await rows(`update clave_internal.vault_points set day_utc=day_utc-$1::int,
      created_at=created_at-$1::int*interval '24 hours',verified_at=verified_at-$1::int*interval '24 hours'
      where day_utc=$2::date`, [days,today])
  }
  for (let d = 7; d > 0; d--) {
    await age(d)
    if (d > 1) assert.deepEqual(await run(), { saved: 1, failed: 0 })
  }
  const before = await points()
  assert.equal(before.length, 7)
  assert.equal(new Set(before.map(p => p.day)).size, 7)
  for (const p of before) {
    assert.ok(p.ok && p.rev === '1' && p.size_bytes === document.length && p.format === 6)
    assert.equal(p.digest, sha(document))
    assert.ok(document.equals(p.document))
  }
  if (connect) {
    const second = await connect()
    await db.exec('begin')
    assert.deepEqual(await run(), { saved: 1, failed: 0 })
    assert.deepEqual((await second.query('select * from clave_internal.archive_daily()')).rows[0], { saved: 0, failed: 0 })
    await db.exec('rollback')
    assert.deepEqual(await points(), before)
  }
  await db.exec('begin')
  assert.deepEqual(await run(), { saved: 1, failed: 0 })
  await db.exec('rollback')
  assert.deepEqual(await points(), before)
  // Corruption entre copie et relecture. Le témoin d’éviction échoue même
  // si une suppression anticipée était ensuite annulée par le sous-bloc.
  await db.exec(`create function public.damage() returns trigger language plpgsql as $$
    begin new.document := set_byte(new.document,28,get_byte(new.document,28) # 1); return new; end $$;
    create trigger damage before insert on clave_internal.vault_points for each row execute function public.damage();
    create sequence public.early_delete;
    grant usage on public.early_delete to clave_archivist;
    create function public.eviction() returns trigger language plpgsql as $$
    begin if not exists (select from clave_internal.vault_points p
      where p.day_utc=(now() at time zone 'UTC')::date and p.verified_at is not null
      and clave_internal.point_valid(p)) then perform nextval('public.early_delete'); end if;
      return old; end $$;
    create trigger eviction before delete on clave_internal.vault_points for each row execute function public.eviction();`)
  assert.deepEqual(await run(), { saved: 0, failed: 1 })
  assert.deepEqual(await points(), before)
  await db.exec('drop trigger damage on clave_internal.vault_points')
  assert.deepEqual(await run(), { saved: 1, failed: 0 })
  assert.equal((await one('select is_called from public.early_delete')).is_called, false)
  const after = await points()
  assert.equal(after.length, 7)
  assert.deepEqual(after.slice(0, 6), before.slice(1))
  assert.equal(after.at(-1).day, today)
  await rerun()
  const read = () => rows('select * from clave_internal.read_points($1,$2,$3,$4,$5)', [project,vault,admin,packets[0].hash,today])
  await role('clave_verifier')
  assert.ok(document.equals((await read())[0].document))
  await role('clave_verifier', other)
  await assert.rejects(read())
  await db.exec('reset role; begin')
  await rows('update clave_internal.vault_points set digest=sha256(document || document) where day_utc=$1', [today])
  await role('clave_verifier')
  assert.deepEqual(await read(), [])
  await db.exec('rollback; reset role')
  console.log('Sept jours UTC, intégrité, interruption, éviction et relecture vérifiés.')
}

async function edge() {
  // Auth est simulé. Le traitement HTTP, Web Crypto, ML-KEM et la transaction
  // sont ceux de la passerelle. Même connexion réutilisée entre les comptes.
  const call = async (value, sessionClaims = claims, status = 200) => {
    const run = gateway({
      backups: true,
      project, authenticate: async () => sessionClaims,
      connect: async () => ({ query: db.query.bind(db), end: async () => {} }),
      validateKem: key => ml_kem768.encapsulate(key).sharedSecret.fill(0),
    })
    const response = await run(new Request('https://local.invalid/clave-gateway', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value),
    }))
    assert.equal(response.status, status)
    const result = await response.json()
    if (status !== 200) assert.deepEqual(result, { erreur: 'Requête refusée.' })
    return result
  }
  const issue = { op: 'challenge', vault }
  await call(issue, { ...claims, sub: other }, 403)
  await call(issue, { ...claims, session_id: other }, 403)
  await call(issue, { ...claims, aal: 'aal1' }, 403)
  await call({ ...issue, vault: other }, claims, 403)
  await call({ ...issue, owner_id: owner }, claims, 400)
  await rows("update auth.sessions set not_after=now()-interval '1 second'")
  await call(issue, claims, 403)
  await rows('update auth.sessions set not_after=null')
  // Signer de vraies lectures avec une clé de test éphémère. Rétablir la
  // publique Rust de la fixture avant les transitions du registre.
  const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign','verify'])
  const install = key => rows('update clave_internal.devices set signing=$1 where device_id=$2', [key,admin])
  await install(Buffer.from(await crypto.subtle.exportKey('raw', keys.publicKey)))
  const read = async (op, data = null) => {
    const { nonce } = await call(issue)
    const body = { op, vault, actor: admin, nonce, head: { number: 1, hash: [...packets[0].hash] }, data }
    body.signature = [...new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' },
      keys.privateKey, encode('transport', transport(scope, session, body))))]
    const result = await call(body)
    await call(body, claims, 403)
    return result
  }
  assert.deepEqual((await read('history')).entries, [packets[0].entry])
  assert.deepEqual((await read('batch')).envelopes, packets[0].envelopes)
  const { points } = await read('points')
  assert.ok(points.length === 7 && points.every(p => p.document === null))
  const [point] = (await read('point', points[0].day_utc)).points
  assert.equal(point.sha256, sha(document))
  assert.ok(Buffer.from(point.document, 'base64').equals(document))
  await install(Buffer.from(root.signing))
  for (const [i, packet] of packets.slice(1).entries()) {
    const { entry, envelopes, hash } = packet
    const proposal = { op: 'append', vault, actor: uuid(entry.change.actor),
      nonce: '00000000-0000-4000-8000-00000000000' + i, head: entry.change.parent,
      data: { entry, distribution: envelopes ?? null, challenge: i === 1 ? challenge : null },
      signature: signatures[i] }
    const token = await call(issue)
    assert.notEqual(token.nonce, proposal.nonce)
    await call(proposal, claims, 403)
    await rows("update clave_internal.device_challenges set nonce=$1,deadline=now()-interval '1 second'", [proposal.nonce])
    await call(proposal, claims, 403)
    await rows("update clave_internal.device_challenges set deadline=now()+interval '60 seconds'")
    const altered = structuredClone(proposal)
    altered.signature[5] ^= 1
    await call(altered, claims, 403)
    await call({ ...proposal, actor: other }, claims, 403)
    await call({ ...proposal, vault: other }, claims, 403)
    assert.equal(Number((await one('select seq from clave_internal.device_heads')).seq), i + 1)
    assert.deepEqual(await call(proposal), { number: i + 2, hash: [...hash] })
    await call(proposal, claims, 403)
    assert.equal((await rows('select * from clave_internal.device_challenges')).length, 0)
    if (i === 1) assert.equal((await rows("select * from clave_internal.devices where device_role='Admin'")).length, 2)
  }
  const [last] = await rows('select recipient from clave_internal.device_envelopes')
  assert.equal(last.recipient, uuid(candidate.id))
  assert.equal((await rows('select * from clave_internal.device_envelopes')).length, 1)
  await role('clave_verifier')
  await assert.rejects(rows('select * from clave_internal.read_points($1,$2,$3,$4,null)', [project, vault, admin, packets[3].hash]))
  await db.exec('reset role')
  await rows('delete from auth.users where id=$1', [owner])
  assert.deepEqual(await rows('select * from clave_internal.vault_points'), [])
  console.log('Passerelle, session, signatures Rust, défis, deux administrateurs, rotation et révocation vérifiés.')
}

try {
  console.log('PostgreSQL', (await one('show server_version')).server_version)
  await setup()
  await isolation()
  await archive()
  await edge()
} catch (error) {
  console.error('Échec du banc local', error.code, error.routine, error.position,
    error.stack?.split('\n').filter(line => line.includes('phase332.mjs:')).join('\n'))
  process.exitCode = 1
} finally {
  await close()
}
