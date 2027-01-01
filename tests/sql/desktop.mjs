// Piloté par les tests Rust d’amorçage et de synchronisation de deux profils.
// Les deux extrémités échangent les JSON compacts par tubes, sans serveur HTTP.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { localDatabase } from './localDatabase.mjs'
import { installGateway } from './gatewaySchema.mjs'
import { authentication, gateway } from '../../supabase/functions/clave-gateway/gateway.js'

const { ml_kem768 } = createRequire(resolve('package.json'))('@noble/post-quantum/ml-kem.js')
const project = '01a2b39c-5985-74e8-9d0f-1a50a5f3d79c'
const account = '11111111-1111-4111-8111-111111111111'
const sessions = ['33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444']
const check = await readFile(new URL('../../supabase/operations/verifier_premier_administrateur.sql', import.meta.url), 'utf8')
const { db, close, connect } = await localDatabase(process.argv[2] === 'postgres')
const rows = async (q, args) => (await db.query(q, args)).rows
const auth = 'https://local.invalid/auth/v1'
const run = gateway({
  project,
  backups: true,
  authenticate: authentication(auth, '', async url => {
    assert.equal(url, auth + '/user')
    return Response.json({ id: account, is_anonymous: false, email_confirmed_at: '2026-01-01',
      factors: [{ factor_type: 'totp', status: 'verified' }] })
  }),
  connect: () => ({ query: db.query.bind(db), end: async () => {} }),
  validateKem: key => ml_kem768.encapsulate(key).sharedSecret.fill(0),
})

function send(body, session_id) {
  const claims = { sub: account, session_id, iss: auth, role: 'authenticated', aud: 'authenticated',
    exp: 4102444800, aal: 'aal2', amr: [{ method: 'password' }, { method: 'totp' }], is_anonymous: false }
  const token = 'fake.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.test'
  const publication = body.startsWith('{"op":"publish",') ||
    (body.startsWith('{"op":"append",') && Buffer.byteLength(body) > 512 * 1024)
  const type = publication ? 'application/vnd.clave.sync+json' : 'application/json'
  return run(new Request('https://local.invalid/functions/v1/clave-gateway', {
    method: 'POST', headers: { 'Content-Type': type, Authorization: 'Bearer ' + token }, body,
  }))
}

let step = 0
let unchanged = 0
const refused = []
const latency = process.argv[3] === '--latency'
const sync = latency || process.argv[3] === '--sync'
let revision = 1
let interfaceTest
// L’association en ligne réunit deux coffres remplis et publie leur union.
const pairing = process.env.CLAVE_TEST_PAIRING === '1'
let installation
let lines
try {
  await installGateway(db, connect)
  assert.deepEqual(await rows(check), [])
  if (pairing) {
    for (const role of ['anon', 'authenticated', 'service_role', 'clave_registry_writer', 'clave_verifier']) {
      assert.deepEqual(await rows(`select has_table_privilege($1,'clave_internal.enrollments',
        'SELECT,INSERT,UPDATE,DELETE') as direct, has_function_privilege($1,
        'public.clave_enrollment(text,uuid,jsonb)','execute') as rpc`, [role]),
      [{ direct: false, rpc: role === 'authenticated' }])
    }
  }
  let first
  lines = createInterface({ input: process.stdin })
  for await (const body of lines) {
    if (step === 0) {
      // Utiliser data de la véritable sérialisation de SignUp, avant tout défi.
      const data = JSON.parse(body)
      assert.deepEqual(Object.keys(data), ['clave_device_v1'])
      assert.match(data.clave_device_v1, /^[a-f0-9]{64}$/)
      await rows('insert into auth.users(id,raw_user_meta_data) values ($1,$2)', [account, body])
      const [origin] = await rows("select encode(commitment,'hex') as hash from clave_internal.device_origins where owner_id=$1", [account])
      assert.ok(origin.hash === data.clave_device_v1)
      assert.equal((await rows(check))[0].etat, 'en attente')
      for (const sid of sessions) await rows("insert into auth.sessions values ($1,$2,'aal2',null)", [sid, account])
      process.stdout.write('ok\n')
    } else if (sync) {
      if (body === 'fin') break
      const session = sessions[Number(body[0])]
      const raw = body.slice(1)
      if (!latency && raw === 'archive') {
        assert.deepEqual(await rows('select * from clave_internal.archive_daily()'), [{ saved: 1, failed: 0 }])
        process.stdout.write('ok\n')
        continue
      }
      if (latency && raw === 'clic') {
        const { openWindows } = await import('./syncLatency.mjs')
        interfaceTest = await openWindows()
        process.stdout.write(await interfaceTest.save() + '\n')
        continue
      }
      if (interfaceTest && raw.startsWith('{"affichage":')) {
        const ms = await interfaceTest.receive(JSON.parse(raw).affichage)
        process.stdout.write(ms + '\n')
        continue
      }
      if (raw !== 'signal' && JSON.parse(raw).p_action) {
        const { p_action, p_id, p_packet } = JSON.parse(raw)
        if (p_action === 'chercher') installation = p_id
        const claims = { sub: account, session_id: session, aal: 'aal2', is_anonymous: false, exp: 4102444800,
          role: 'authenticated', aud: 'authenticated', amr: [{ method: 'password' },
            { method: 'totp', timestamp: Math.floor(Date.now() / 1000) - (p_action === 'recevoir' ? 0 : 90) }] }
        if (p_action === 'recevoir') {
          // La révocation ciblée efface le paquet même si le poste demandeur
          // est hors ligne. Annuler ensuite la transaction de contrôle.
          await db.exec('begin')
          await db.exec(`update clave_internal.devices set device_role = null, revoked_at = clock_timestamp()
            where device_id = (select member_id from clave_internal.enrollments)`)
          assert.deepEqual(await rows('select 1 from clave_internal.enrollments'), [])
          await db.exec('rollback')
          // Même demande, session différente, ancien TOTP ou délai dépassé.
          // Les refus doivent rester sans effet sur la vraie transaction.
          const other = '55555555-5555-4555-8555-555555555555'
          const foreign = '66666666-6666-4666-8666-666666666666'
          for (const [changes, expired] of [
            [{ session_id: sessions[0] }],
            [{ sub: other, session_id: foreign }],
            [{ amr: [{ method: 'password' }, { method: 'totp', timestamp: 1 }] }],
            [{}, 'demande'],
          ]) {
            await db.exec('begin')
            if (expired === 'demande') await db.exec('update clave_internal.enrollments set requested_at = requested_at - 300')
            if (changes.sub) {
              await rows('insert into auth.users(id) values ($1)', [other])
              await rows("insert into auth.sessions values ($1,$2,'aal2',null)", [foreign, other])
            }
            await rows("select set_config('request.jwt.claims',$1,true)", [JSON.stringify({ ...claims, ...changes })])
            await db.exec('set local role authenticated')
            const [rejected] = await rows("select public.clave_enrollment('recevoir',$1,'{}') as reply", [p_id])
            assert.deepEqual(rejected.reply, { etape: 'absent' })
            await db.exec('rollback')
          }
        }
        await db.exec('begin')
        await rows("select set_config('request.jwt.claims',$1,true)", [JSON.stringify(claims)])
        await db.exec('set local role authenticated')
        const [result] = await rows('select public.clave_enrollment($1,$2,$3) as reply', [p_action, p_id, JSON.stringify(p_packet)])
        if (p_action === 'recevoir') {
          const [again] = await rows("select public.clave_enrollment('recevoir',$1,'{}') as reply", [p_id])
          assert.deepEqual(again.reply, { etape: 'absent' })
          const [other] = await rows("select public.clave_enrollment('chercher',gen_random_uuid(),'{}') as reply")
          assert.deepEqual(other.reply, { etape: 'absent' })
          const [cancel] = await rows("select public.clave_enrollment('retirer',$1,'{}') as reply",
            [Buffer.from(result.reply.paquet.identity.id).toString('hex')])
          assert.deepEqual(cancel.reply, { etape: 'absent' })
          // Après une coupure, la même installation peut ouvrir une nouvelle
          // demande. Le jeton utilisé avant la coupure ne suffit pas.
          await db.exec('savepoint reprise')
          await rows("select set_config('request.jwt.claims',$1,true)",
            [JSON.stringify({ ...claims, session_id: sessions[0] })])
          const [retry] = await rows("select public.clave_enrollment('chercher',$1,'{}') as reply", [installation])
          assert.equal(retry.reply.etape, 'validation')
          assert.notEqual(retry.reply.id, p_id)
          const [stale] = await rows("select public.clave_enrollment('recevoir',$1,'{}') as reply", [retry.reply.id])
          assert.deepEqual(stale.reply, { etape: 'absent' })
          await db.exec('rollback to savepoint reprise')
        }
        await db.exec('commit')
        if (p_action === 'confirmer') {
          assert.equal(result.reply.etape, 'confirme')
          assert.deepEqual(await rows('select 1 from clave_internal.enrollments'), [])
        }
        process.stdout.write(JSON.stringify(result.reply) + '\n')
        continue
      }
      if (raw === 'signal') {
        const claims = { sub: account, session_id: session, aal: 'aal2', is_anonymous: false, exp: 4102444800 }
        await db.exec('begin')
        try {
          await rows("select set_config('request.jwt.claims',$1,true),set_config('realtime.topic',$2,true)",
            [JSON.stringify(claims), 'clave:' + account])
          await db.exec('set local role authenticated')
          const hints = await rows("select * from realtime.messages where event = 'vault_changed' order by (payload->>'revision')::bigint")
          const calls = await rows("select * from realtime.messages where event = 'device_pair_requested'")
          assert.deepEqual(calls, [])
          const expected = latency ? ++revision : pairing ? 4 : 3
          assert.deepEqual(hints.map(h => h.payload), Array.from({ length: expected }, (_, i) => ({ revision: String(i + 1) })))
          const { extension, topic, private: restricted, event, payload } = hints.at(-1)
          assert.equal(restricted, true)
          const frame = { topic: 'realtime:' + topic, event: extension, payload: { type: extension, event, payload } }
          process.stdout.write(JSON.stringify(frame) + '\n')
        } finally {
          await db.exec('rollback')
        }
        continue
      }
      const result = await send(raw, session)
      if (!latency && result.status === 403 && session === sessions[1]) {
        const { op, nonce } = JSON.parse(raw)
        refused.push({ op, nonce })
        process.stdout.write('refus\n')
        continue
      }
      if (![200, 409].includes(result.status)) throw new Error('Opération refusée')
      const request = JSON.parse(raw)
      if (request.op === 'pull' && request.data.known) {
        const reply = await result.clone().json()
        if (reply.revision === request.data.known.revision) {
          assert.equal(reply.document, null)
          assert.equal(reply.digest, request.data.known.digest)
          unchanged++
        } else assert.ok(reply.document)
      }
      process.stdout.write(result.status === 409 ? 'conflit\n' : (await result.text()) + '\n')
    } else {
      const session = sessions[step < 3 ? 0 : 1]
      const response = await send(body, session)
      assert.equal(response.status, 200)
      const reply = await response.text()
      if (step % 2 === 0) {
        assert.equal((await send(body, session)).status, 403)
        if (first) assert.ok(reply === first)
        first = reply
        await db.exec('begin read only')
        const [result] = await rows(check)
        await db.exec('rollback')
        // pg conserve les count(*) de type bigint sous forme de chaînes.
        for (const k of ['appareils','entrees','enveloppes','defis','coffres']) result[k] = Number(result[k])
        assert.deepEqual(result, { role: 'Admin', etat: 'actif', identite_conforme: true, racine_complete: true,
          appareils: 1, entrees: 1, enveloppes: 1, defis: 0, coffres: 0 })
      }
      process.stdout.write(reply + '\n')
    }
    if (++step === 5 && !sync) break
  }
  if (sync) {
    assert.ok(unchanged > 0)
    const [v] = await rows('select revision::text from public.clave_vaults')
    assert.equal(v.revision, latency ? String(revision) : pairing ? '7' : '5')
    assert.equal((await rows("select count(*)::text n from clave_internal.devices where revoked_at is not null"))[0].n, latency ? '0' : pairing ? '2' : '1')
    assert.equal((await rows("select epoch::text from clave_internal.device_heads"))[0].epoch, latency ? '1' : pairing ? '3' : '2')
    if (pairing) assert.deepEqual(await rows("select claimed_by from clave_internal.enrollments"), [{ claimed_by: null }])
    // Changement de tête, puis révocation. Seul le dernier défi du poste
    // révoqué doit subsister, sa transaction a été annulée.
    assert.deepEqual(refused.map(r => r.op), latency ? [] : ['pull', 'pull', 'history'])
    assert.deepEqual(await rows('select session_id, nonce from clave_internal.device_challenges'),
      latency ? [] : [{ session_id: sessions[1], nonce: refused.at(-1).nonce }])
  } else assert.equal(step, 5)
} catch (error) {
  // L’échec ne doit jamais journaliser de paquet ou de métadonnée Auth.
  console.error('Échec du banc desktop à l’étape', step, error.code ?? error.name)
  process.exitCode = 1
} finally {
  await interfaceTest?.close()
  lines?.close()
  process.stdin.pause()
  await close()
}
