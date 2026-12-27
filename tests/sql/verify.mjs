// Exécuter depuis le répertoire temporaire contenant PGlite. Aucune connexion externe.
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'

const { PGlite } = createRequire(resolve('package.json'))('@electric-sql/pglite')
const db = new PGlite()
const sql = path => readFile(new URL(path, import.meta.url), 'utf8')
try {
  await db.exec(await sql('./hosted.sql'))
  await db.exec(await sql('../../supabase/migrations/20261220193234_clave_cloud_vaults.sql'))
  await db.exec(await sql('./clave_cloud.sql'))
  const id = '00000000-0000-4000-8000-000000000001'
  await db.exec(`
    insert into auth.users values ('${id}');
    insert into public.clave_vaults values ('${id}',1,decode('01','hex'));
    update public.clave_vaults set revision = 2;
    set role authenticated;
    set request.jwt.claims = '{"sub":"${id}","is_anonymous":false}';
    set realtime.topic = 'clave:${id}';
  `)
  const messages = async () => (await db.query('select * from realtime.messages')).rows
  for (const table of ['public.clave_vaults', 'realtime.messages']) {
    const plan = await db.query(`explain (costs off) select * from ${table}`)
    assert.match(JSON.stringify(plan.rows), /InitPlan/)
  }
  const hint = { extension: 'broadcast', topic: 'clave:' + id, private: true, event: 'vault_changed', payload: {} }
  assert.deepEqual(await messages(), [hint, hint])
  await db.exec("set realtime.topic = 'clave:autre'")
  assert.deepEqual(await messages(), [])
  await db.exec(`set realtime.topic = 'clave:${id}'; set request.jwt.claims = '{"sub":"00000000-0000-4000-8000-000000000002","is_anonymous":false}'`)
  assert.deepEqual(await messages(), [])
  await db.exec('reset role; delete from auth.users')
  assert.deepEqual((await db.query('select * from public.clave_vaults')).rows, [])
  console.log('Migration, privilèges, RLS, notifications simulées et suppression en cascade vérifiés.')
} finally {
  await db.close()
}
