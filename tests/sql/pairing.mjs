// Deux comptes fictifs, aucune connexion à un projet hébergé.
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { installGateway } from './gatewaySchema.mjs'
import { localDatabase } from './localDatabase.mjs'

const { db, close, connect } = await localDatabase(process.argv.includes('--postgres'))
const rows = async (q, args) => (await db.query(q, args)).rows
const sub = randomUUID()
const other = randomUUID()
const a = randomUUID()
const b = randomUUID()
const c = randomUUID()
const hash = randomBytes(32)
const packet = { head: { number: 1, hash: [...hash] }, scope: {}, entries: [{}], challenge: null }
const absent = { etape: 'absent' }

async function call(session_id, action, id = null, body = {}, changes = {}, role = 'authenticated') {
  const claims = { sub, session_id, role: 'authenticated', aud: 'authenticated', exp: 4102444800,
    is_anonymous: false, aal: 'aal2', amr: [{ method: 'password' }, { method: 'totp' }], ...changes }
  await db.exec('begin')
  try {
    await rows("select set_config('request.jwt.claims',$1,true)", [JSON.stringify(claims)])
    await db.exec('set local role ' + role)
    const [result] = await rows('select public.clave_pairing($1,$2,$3) as reply', [action, id, JSON.stringify(body)])
    await db.exec('commit')
    return result.reply
  } catch (error) {
    await db.exec('rollback')
    throw error
  }
}

try {
  await installGateway(db, connect)
  await rows('insert into auth.users(id) values ($1),($2)', [sub, other])
  for (const sid of [a, b, c]) {
    await rows("insert into auth.sessions values ($1,$2,'aal2',null)", [sid, sid === c ? other : sub])
  }
  for (const role of ['anon', 'authenticated', 'service_role', 'clave_registry_writer', 'clave_verifier']) {
    assert.deepEqual(await rows(`select has_table_privilege($1,'clave_internal.device_pairing',
      'SELECT,INSERT,UPDATE,DELETE') as table_access, has_function_privilege($1,
      'public.clave_pairing(text,uuid,jsonb)','execute') as rpc`, [role]),
    [{ table_access: false, rpc: role === 'authenticated' }])
  }
  assert.deepEqual(await rows(`select relrowsecurity,relforcerowsecurity from pg_class
    where oid = 'clave_internal.device_pairing'::regclass`), [{ relrowsecurity: true, relforcerowsecurity: true }])
  await assert.rejects(call(b, 'chercher', null, {}, {}, 'anon'), { code: '42501' })
  for (const claims of [
    { sub: other }, { session_id: randomUUID() }, { aal: 'aal1' }, { exp: 1 }, { amr: [] },
    { is_anonymous: true }, { role: 'anon' }, { aud: 'autre' }, { amr: [{ method: 'totp' }] },
    { amr: [{ method: 'password' }, { method: 'totp' }, { method: 'recovery' }] },
  ]) await assert.rejects(call(b, 'chercher', null, {}, claims), { code: 'P0001' })
  assert.deepEqual(await call(b, 'chercher'), absent)
  await assert.rejects(call(a, 'offre', null, packet), { code: 'P0001' })
  await rows('insert into clave_internal.device_heads values ($1,$2,$3,1,1,$4,1,1)', [sub, randomUUID(), randomUUID(), hash])
  const document = randomBytes(125)
  document.write('CLS6')
  document.writeBigInt64BE(1n, 4)
  document.writeBigInt64BE(1n, 12)
  await rows('insert into public.clave_vaults values ($1,1,$2)', [sub, document])
  for (let n = 0; n < 3; n++) assert.deepEqual(await call(b, 'chercher'), absent)
  assert.deepEqual(await rows("select topic,private,payload from realtime.messages where event = 'device_pair_requested'"),
    [{ topic: 'clave:' + sub, private: true, payload: {} }])
  for (const edit of [{ contenu: 'refus' }, { entries: [] }, { challenge: {} }, { head: { number: 2 } },
    { entries: ['x'.repeat(1048576)] }]) {
    await assert.rejects(call(a, 'offre', null, { ...packet, ...edit }), { code: 'P0001' })
  }
  const { id } = await call(a, 'offre', null, packet)
  assert.ok(id)
  assert.deepEqual(await call(a, 'chercher'), absent)
  assert.deepEqual(await call(c, 'chercher', null, {}, { sub: other }), absent)
  assert.deepEqual(await call(b, 'offre', null, packet), absent)
  assert.deepEqual(await call(b, 'chercher'), { etape: 'offre', id, paquet: packet })
  assert.deepEqual(await call(a, 'suivre', randomUUID()), absent)
  for (const op of ['demande', 'defi', 'preuve', 'accord', 'annuler', 'suivre']) {
    await assert.rejects(call(b, op, id, { candidat: randomUUID() }), { code: 'P0001' })
  }
  await rows("update auth.sessions set aal='aal1' where id=$1", [a])
  assert.deepEqual(await call(b, 'chercher'), absent)
  await rows("update auth.sessions set aal='aal2' where id=$1", [a])
  assert.deepEqual(await call(a, 'annuler', id), { etape: 'annule' })
  assert.deepEqual(await call(b, 'chercher'), absent)
  const next = await call(a, 'offre', null, packet)
  assert.notEqual(next.id, id)
  assert.deepEqual(await call(a, 'suivre', id), absent)
  await db.exec("update clave_internal.device_pairing set deadline = now() - interval '1 second'")
  assert.deepEqual(await call(a, 'suivre', next.id), absent)
  assert.deepEqual(await call(b, 'chercher'), absent)
  assert.deepEqual(await rows('select * from clave_internal.devices'), [])
  console.log('Association validée, isolation des sessions, expiration, anti-rejeu et signal privé sans contenu.')
} finally {
  await close()
}
