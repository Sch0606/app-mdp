// Deux clés P-256 et deux sessions exclusivement synthétiques. Le contenu
// de la fixture est opaque. Le test Rust desktop couvre l’AEAD et ML-KEM.
import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { installGateway } from './gatewaySchema.mjs'
import { localDatabase } from './localDatabase.mjs'
import { gateway } from '../../supabase/functions/clave-gateway/gateway.js'
import { encode, id, transport } from '../../supabase/functions/clave-gateway/protocol.js'

const { db, close, connect } = await localDatabase(process.argv.includes('--postgres'))
const rows = async (q, args) => (await db.query(q, args)).rows
const project = randomUUID()
const sub = randomUUID()
const vault = randomUUID()
const scope = { project: id(project), account: id(sub), vault: id(vault) }
const head = { number: 1, hash: [...randomBytes(32)] }
const sha = doc => createHash('sha256').update(doc).digest('hex')

async function device(role) {
  const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const actor = randomUUID()
  const session_id = randomUUID()
  const claims = { sub, session_id, exp: 4102444800, aal: 'aal2', is_anonymous: false }
  const signing = Buffer.from(await crypto.subtle.exportKey('raw', keys.publicKey))
  await rows("insert into auth.sessions values ($1,$2,'aal2',null)", [session_id, sub])
  if (role) await rows(`insert into clave_internal.devices
    (owner_id,vault_id,device_id,signing,receiving,display_name,platform,authorized_at,device_role,first_epoch)
    values ($1,$2,$3,$4,$5,'Essai','windows',now(),$6,1)`, [sub, vault, actor, signing, randomBytes(1184), role])
  const sql = connect ? await connect() : db
  async function send(body, intercept = () => {}) {
    const run = gateway({ project, backups: true, authenticate: () => claims, connect: () => ({
      query: async (q, args) => { await intercept(q, args); return sql.query(q, args) }, end: async () => {},
    }) })
    const type = body.op === 'publish' ? 'application/vnd.clave.sync+json' : 'application/json'
    return run(new Request('https://local.invalid/clave-gateway', {
      method: 'POST', headers: { 'Content-Type': type }, body: JSON.stringify(body),
    }))
  }
  async function packet(base, size = 125, known) {
    const ticket = await send({ op: 'challenge', vault })
    assert.equal(ticket.status, 200)
    const { nonce } = await ticket.json()
    const body = { op: base === null ? 'pull' : 'publish', vault, actor, nonce, head, data: { epoch: 1 }, signature: [] }
    if (known) body.data.known = known
    if (base !== null) {
      const doc = randomBytes(size)
      doc.write('CLS6')
      doc.writeBigInt64BE(1n, 4)
      doc.writeBigInt64BE(BigInt(base) + 1n, 12)
      body.document = doc.toString('base64')
      Object.assign(body.data, { base: String(base), revision: String(BigInt(base) + 1n), digest: sha(doc) })
    }
    body.signature = [...new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' },
      keys.privateKey, encode('transport', transport(scope, session_id, body))))]
    return body
  }
  async function archive(day = null) {
    const { nonce } = await (await send({ op: 'challenge', vault })).json()
    const body = { op: day ? 'point' : 'points', vault, actor, nonce, head, data: day }
    body.signature = [...new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' },
      keys.privateKey, encode('transport', transport(scope, session_id, body))))]
    return send(body)
  }
  async function manage(kind, target) {
    const { nonce } = await (await send({ op: 'challenge', vault })).json()
    const sign = async (domain, data) => [...new Uint8Array(await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, encode(domain, data)))]
    const body = { op: 'activity', vault, actor, nonce, head, data: null }
    if (kind) {
      const change = { parent: head, at: Math.floor(Date.now() / 1000), actor: id(actor), epoch: 1, action: { [kind]: id(target) } }
      const entry = { change, batch: null, signature: await sign('entry', [scope, change, null]) }
      body.op = 'append'
      body.data = { entry, distribution: null, challenge: null }
    }
    body.signature = await sign('transport', transport(scope, session_id, body))
    const response = await send(body)
    if (kind && response.ok) Object.assign(head, await response.json())
    return response
  }
  return { actor, send, packet, claims, archive, manage }
}

const notifications = () => rows("select * from realtime.messages order by (payload->>'revision')::bigint")
async function checkChannels(claims) {
  const topic = 'clave:' + sub
  const other = randomUUID()
  const sid = randomUUID()
  await rows('insert into auth.users(id) values ($1)', [other])
  await rows("insert into auth.sessions values ($1,$2,'aal2',null)", [sid, other])
  // Simuler les lignes de sonde de Realtime, même avec une autre politique permissive.
  await db.exec(`grant usage on schema realtime,auth to anon;
    grant select,insert on realtime.messages to anon;
    create policy produit_tiers on realtime.messages for all using (true) with check (true);`)
  async function check(jwt, channel, allowed, role = 'authenticated') {
    await db.exec('begin')
    try {
      await rows("select set_config('request.jwt.claims',$1,true),set_config('realtime.topic',$2,true)", [JSON.stringify(jwt), channel])
      await rows("insert into realtime.messages(extension,topic) values ('broadcast',$1),('presence',$1)", [channel])
      await db.exec('set local role ' + role)
      assert.deepEqual(await rows('select extension from realtime.messages where event is null'), allowed ? [{ extension: 'broadcast' }] : [])
      await assert.rejects(rows("insert into realtime.messages(extension,topic) values ('broadcast',$1)", [channel]), { code: '42501' })
    } finally {
      await db.exec('rollback')
    }
  }
  await check(claims, topic, true)
  await check({ ...claims, sub: other, session_id: sid }, topic, false)
  await check({ ...claims, sub: other, session_id: sid }, 'clave:' + other, false)
  await check({ ...claims, is_anonymous: true }, topic, false)
  await check({ ...claims, aal: 'aal1' }, topic, false)
  await check({ ...claims, session_id: randomUUID() }, topic, false)
  await check(claims, topic + ':autre', false)
  await check({}, topic, false, 'anon')
}

try {
  await installGateway(db, connect)
  await rows('insert into auth.users(id) values ($1)', [sub])
  await rows(`insert into clave_internal.device_heads
    (owner_id,project_id,vault_id,seq,head_hash,epoch,distribution_seq) values ($1,$2,$3,1,$4,1,1)`,
  [sub, project, vault, Buffer.from(head.hash)])
  for (const role of ['anon', 'authenticated', 'service_role', 'clave_registry_writer', 'clave_verifier']) {
    const [acl] = await rows(`select has_function_privilege($1,
      'clave_internal.sync_vault(uuid,uuid,uuid,uuid,jsonb,text,bigint,bigint,bigint,bytea,bytea)','execute') as exec,
      has_any_column_privilege($1,'public.clave_vaults','INSERT,UPDATE') as direct`, [role])
    assert.deepEqual(acl, { exec: role === 'clave_verifier', direct: false })
  }
  for (const role of ['anon', 'authenticated']) {
    const [acl] = await rows("select has_any_column_privilege($1,'public.clave_vaults','SELECT') as direct", [role])
    assert.equal(acl.direct, false)
  }
  const a = await device('Admin')
  const b = await device('Member')
  const c = await device(null)
  await checkChannels(a.claims)
  const read = async () => (await a.send(await a.packet(null))).json()
  assert.deepEqual(await read(), { revision: '0', document: null, digest: null })
  assert.equal((await c.send(await c.packet(0))).status, 403)
  const expired = await a.packet(0)
  await rows("update clave_internal.device_challenges set deadline=now()-interval '1 minute' where nonce=$1", [expired.nonce])
  assert.equal((await a.send(expired)).status, 410)
  assert.equal((await a.send(await a.packet(0, 4194305))).status, 400)
  const initial = await a.packet(0)
  const bad = structuredClone(initial)
  bad.signature[0] ^= 1
  assert.equal((await a.send(bad)).status, 403)
  assert.equal((await a.send({ ...initial, document: initial.document.slice(0, -4) })).status, 403)
  assert.equal((await a.send(initial, (q, args) => {
    if (q.includes('sync_vault')) args[9] = randomBytes(32)
  })).status, 403)
  // Échec après INSERT mais avant COMMIT. Le défi doit redevenir disponible.
  assert.equal((await a.send(initial, q => { if (q === 'commit') throw new Error('Interruption') })).status, 503)
  assert.equal((await rows('select * from public.clave_vaults')).length, 0)
  assert.deepEqual(await notifications(), [])
  assert.equal((await a.send(initial)).status, 200)
  await rows('update public.clave_vaults set revision = revision')
  const hint = revision => ({ extension: 'broadcast', topic: 'clave:' + sub, private: true, event: 'vault_changed', payload: { revision } })
  assert.deepEqual(await notifications(), [hint('1')])
  assert.equal((await a.send(initial)).status, 410)
  assert.deepEqual(await read(), { revision: '1', document: initial.document, digest: initial.data.digest })
  const archive = async () => (await rows('select * from clave_internal.archive_daily()'))[0]
  for (let i = 0; i < 8; i++) {
    if (i) await db.exec(`update clave_internal.vault_points set day_utc=day_utc-1,
      created_at=created_at-interval '24 hours',verified_at=verified_at-interval '24 hours'`)
    assert.deepEqual(await archive(), { saved: 1, failed: 0 })
    assert.deepEqual(await archive(), { saved: 0, failed: 0 })
  }
  assert.equal((await b.archive()).status, 403)
  const { points } = await (await a.archive()).json()
  assert.equal(points.length, 7)
  assert.ok(points.every(p => p.document === null))
  const day = points[0].day_utc
  assert.equal((await (await a.archive(day)).json()).points[0].document, initial.document)
  await rows("update clave_internal.vault_points set digest=decode(repeat('00',32),'hex') where day_utc=$1", [day])
  assert.equal((await a.archive(day)).status, 403)
  const known = { revision: '1', digest: initial.data.digest }
  const probe = await b.packet(null, undefined, known)
  assert.deepEqual(await (await b.send(probe)).json(), { ...known, document: null })
  assert.equal((await b.send(probe)).status, 410)
  assert.equal((await c.send(await c.packet(null, undefined, known))).status, 403)
  const changed = await b.packet(null, undefined, { ...known, digest: '0'.repeat(64) })
  assert.deepEqual(await (await b.send(changed)).json(), { ...known, document: initial.document })
  const one = await a.packet(1)
  const two = await b.packet(1)
  const pair = connect ? await Promise.all([a.send(one), b.send(two)]) : [await a.send(one), await b.send(two)]
  assert.deepEqual(pair.map(r => r.status).sort(), [200, 409])
  const winner = pair[0].status === 200 ? one : two
  assert.deepEqual(await read(), { revision: '2', document: winner.document, digest: winner.data.digest })
  const missed = await b.packet(null, undefined, known)
  assert.deepEqual(await (await b.send(missed)).json(), await read())
  assert.equal((await a.send(await a.packet(0))).status, 409)
  assert.deepEqual(await notifications(), [hint('1'), hint('2')])
  if (!connect) {
    await rows(`insert into clave_internal.device_entries
      (owner_id,vault_id,seq,head_hash,actor,action,epoch,signed_at,entry)
      values ($1,$2,1,$3,$4,'Create',1,1,'{}')`, [sub, vault, Buffer.from(head.hash), a.actor])
    const { activity } = await (await a.manage()).json()
    assert.equal(activity.length, 2)
    assert.ok(activity.every(([, time]) => time > 0))
    assert.equal((await b.manage('Promote', b.actor)).status, 403)
    assert.equal((await a.manage('Demote', a.actor)).status, 403)
    assert.equal((await a.manage('Promote', b.actor)).status, 200)
    assert.equal((await b.manage('Demote', a.actor)).status, 200)
    assert.equal((await a.manage('Promote', a.actor)).status, 403)
    assert.equal((await b.manage('Promote', a.actor)).status, 200)
    assert.equal((await a.manage('Demote', b.actor)).status, 200)
  }
  // Modifier le registre après Web Crypto et avant la décision sous verrou.
  if (connect) {
    for (const change of [
      () => rows('update clave_internal.device_heads set head_hash=$1', [randomBytes(32)]),
      () => rows('update clave_internal.devices set device_role=null,revoked_at=now() where device_id=$1', [b.actor]),
    ]) {
      const stale = await b.packet(2)
      assert.equal((await b.send(stale, q => q.includes('sync_vault') && change())).status, 403)
      await rows('update clave_internal.device_heads set head_hash=$1', [Buffer.from(head.hash)])
      assert.equal((await read()).revision, '2')
    }
    assert.equal((await b.send(await b.packet(2))).status, 403)
    const rotation = await a.packet(2)
    assert.equal((await a.send(rotation, async q => {
      if (q.includes('sync_vault')) {
        await assert.rejects(rows('update clave_internal.device_heads set epoch=2,seq=2'), { code: 'P0001' })
      }
    })).status, 200)
  }
  const big = '9007199254740993'
  await rows('update public.clave_vaults set revision=$1, ciphertext=overlay(ciphertext placing int8send($1::bigint) from 13 for 8)', [big])
  assert.equal((await read()).revision, big)
  assert.deepEqual((await notifications()).at(-1), hint(big))
  assert.equal((await a.send(await a.packet(big))).status, 200)
  assert.equal((await read()).revision, '9007199254740994')
  const base = '9007199254740994'
  assert.equal((await a.send(await a.packet(base, 4194304))).status, 200)
  assert.equal(Buffer.from((await read()).document, 'base64').length, 4194304)
  if (connect) {
    // Reproduire sous verrou la projection finale d’une révocation avec
    // rotation. Le banc desktop exerce séparément la transition Revoke signée.
    const member = await device('Member')
    const pending = await member.packet('9007199254740995')
    const rotation = await connect()
    const replacement = randomBytes(125)
    replacement.write('CLS6')
    replacement.writeBigInt64BE(2n, 4)
    replacement.writeBigInt64BE(9007199254740996n, 12)
    const prepare = async () => {
      await rotation.exec('begin')
      await rotation.exec('select 1 from clave_internal.device_heads for update')
      await rotation.query('update public.clave_vaults set revision=revision+1,ciphertext=$1', [replacement])
    }
    await prepare()
    const before = await notifications()
    assert.deepEqual(before.at(-1), hint('9007199254740995'))
    await assert.rejects(rotation.exec('commit'), { code: 'P0001' })
    assert.deepEqual(await notifications(), before)
    assert.equal((await read()).revision, '9007199254740995')
    await prepare()
    let submitted
    const started = new Promise(resolve => { submitted = resolve })
    const write = member.send(pending, q => { if (q.includes('sync_vault')) submitted(true) })
    assert.ok(await Promise.race([started, write.then(() => false)]), 'Publication terminée sans attente')
    let blocked = false
    for (let i = 0; i < 80 && !blocked; ++i) {
      const { rows: [state] } = await rotation.query(`select exists (
        select from pg_stat_activity where pg_backend_pid()=any(pg_blocking_pids(pid))) as blocked`)
      blocked = state.blocked
      if (!blocked) await new Promise(resolve => setTimeout(resolve, 10))
    }
    assert.ok(blocked)
    await rotation.query('update clave_internal.devices set device_role=null,revoked_at=now() where device_id=$1', [member.actor])
    await rotation.query('update clave_internal.device_heads set seq=2,epoch=2,distribution_seq=2,head_hash=$1', [randomBytes(32)])
    await rotation.exec('commit')
    assert.deepEqual(await notifications(), [...before, hint('9007199254740996')])
    assert.equal((await write).status, 403)
    const [final] = await rows('select revision::text,ciphertext from public.clave_vaults')
    assert.equal(final.revision, '9007199254740996')
    assert.deepEqual(final.ciphertext, replacement)
  }
  console.log('Synchronisation, limites, rejeu, droits, annulation et révisions vérifiés.', connect ? 'Concurrence native.' : 'PGlite.')
} finally {
  await close()
}
