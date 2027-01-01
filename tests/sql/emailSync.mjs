import assert from 'node:assert/strict'
import { installGateway } from './gatewaySchema.mjs'
import { localDatabase } from './localDatabase.mjs'
import { beginVerification } from '../../supabase/functions/clave-gateway/gateway.js'

const { db, close } = await localDatabase(false)
try {
  await installGateway(db)
  // La moindre table interne sans RLS forcée bloque toutes les synchronisations.
  await beginVerification(db, true)
  await db.query('rollback')
  const owner = crypto.randomUUID()
  const session = crypto.randomUUID()
  const claims = { sub: owner, session_id: session, aal: 'aal1', is_anonymous: false,
    exp: Math.floor(Date.now() / 1000) + 3600, role: 'authenticated', aud: 'authenticated',
    amr: [{ method: 'password' }] }
  await db.query('insert into auth.users(id) values ($1)', [owner])
  await db.query("insert into auth.sessions values ($1,$2,'aal1',null)", [session, owner])
  await db.query("select set_config('request.jwt.claims',$1,false)", [JSON.stringify(claims)])
  const active = async () => (await db.query('select clave_internal.session_active() as ok')).rows[0].ok
  assert.equal(await active(), false)
  await db.query('insert into clave_internal.email_sync(session_id,owner_id) values ($1,$2)', [session, owner])
  assert.equal(await active(), true)
  const vault = crypto.randomUUID()
  const member = crypto.randomUUID()
  await db.query("insert into clave_internal.device_heads values ($1,$2,$3,1,1,decode(repeat('00',32),'hex'),1,1)",
    [owner, crypto.randomUUID(), vault])
  await db.query("insert into clave_internal.devices (owner_id,vault_id,device_id,signing,receiving,display_name,platform,authorized_at,device_role,first_epoch) values ($1,$2,$3,decode('04'||repeat('00',64),'hex'),decode(repeat('00',1184),'hex'),'Test','windows',now(),'Member',1)",
    [owner, vault, member])
  await db.query('insert into clave_internal.enrollments(owner_id,vault_id,member_id,packet) values ($1,$2,$3,$4)',
    [owner, vault, member, JSON.stringify({ test: true })])
  const enroll = async (action, id) => (await db.query("select public.clave_enrollment($1,$2,'{}') as result",
    [action, id])).rows[0].result
  const installation = crypto.randomUUID()
  const challenge = await enroll('chercher', installation)
  assert.equal(challenge.etape, 'validation')
  assert.equal((await enroll('recevoir', challenge.id)).etape, 'recu')
  assert.equal((await enroll('recevoir', challenge.id)).etape, 'absent')
  assert.equal((await enroll('chercher', installation)).etape, 'absent')
  assert.equal(await active(), true)
  await db.query("insert into auth.mfa_factors values ($1,$2,'totp','verified',now(),now())", [crypto.randomUUID(), owner])
  assert.equal(await active(), false)
  await db.query('delete from auth.users where id=$1', [owner])
  assert.equal((await db.query('select * from clave_internal.email_sync')).rows.length, 0)
} finally {
  await close()
}
