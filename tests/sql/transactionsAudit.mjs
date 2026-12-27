// Comparaison hors ligne de la migration refusée avec la correction intégrée.
// Utilise uniquement deux bases temporaires et un vecteur synthétique Rust.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { localDatabase } from './localDatabase.mjs'
import * as migrations from './migrations.mjs'
import { publicVector, uuid } from './publicVector.mjs'

const file = path => readFile(new URL(path, import.meta.url), 'utf8')
const { scope, root, candidate, packets } = await publicVector(process.argv[2])
const [initial, request, approval, rotation] = packets
const [project, owner, vault, admin, other] = [scope.project, scope.account, scope.vault, root.id, candidate.id].map(uuid)
const accountB = uuid(Array(16).fill(7))
const vaultB = uuid(Array(16).fill(8))

async function seed(db, account, id) {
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

async function checkPrivileges(db, rows, role) {
  const defs = await rows(`select proname,prosecdef,pg_get_userbyid(proowner) as owner,
      'search_path=""'=any(proconfig) as secured,has_function_privilege('clave_verifier',p.oid,'execute') as allowed,
      exists (select from unnest(array['anon','authenticated','service_role']) r
              where has_function_privilege(r,p.oid,'execute')) as exposed
    from pg_proc p where pronamespace='clave_internal'::regnamespace
      and proname in ('device_bytes','device_fields','registry_history','registry_batch','registry_append')`)
  assert.equal(defs.length, 5)
  for (const f of defs) {
    assert.equal(f.owner, 'clave_registry_writer')
    assert.equal(f.prosecdef, f.proname.startsWith('registry_'))
    assert.equal(f.allowed, f.prosecdef)
    assert.ok(f.secured && !f.exposed)
  }
  const roles = await rows(`select rolname from pg_roles where rolname in ('clave_registry_writer','clave_verifier')
    and not (rolcanlogin or rolinherit or rolbypassrls or rolsuper or rolcreaterole)
    and not has_schema_privilege(oid,'clave_internal','CREATE')
    and not has_table_privilege(oid,'public.clave_vaults','INSERT,UPDATE,DELETE,TRUNCATE')`)
  assert.equal(roles.length, 2)
  const table = 'clave_internal.device_envelopes'
  const tables = await rows(`select relname, has_table_privilege('clave_registry_writer',oid,'DELETE') as can_delete
    from pg_class where relnamespace='clave_internal'::regnamespace and relkind='r'
      and relrowsecurity and relforcerowsecurity and relowner <> 'clave_registry_writer'::regrole`)
  assert.equal(tables.length, 5)
  assert.deepEqual(tables.filter(t => t.can_delete).map(t => t.relname), ['device_envelopes'])
  const columns = await rows(`select attname from pg_attribute where attrelid=$1::regclass and attnum>0
    and has_column_privilege('clave_registry_writer',attrelid,attnum,'UPDATE') order by attname`, [table])
  assert.deepEqual(columns.map(c => c.attname), ['ciphertext','distribution_seq','kem','nonce'])
  assert.deepEqual(await rows(`select policyname from pg_policies where schemaname='clave_internal'
    and tablename='device_envelopes' and cmd='DELETE' and permissive='RESTRICTIVE'`),
  [{ policyname: 'envelope_delete_revoked_only' }])
  const forbidden = p => assert.rejects(p, e => e.code === '42501')
  for (const caller of ['anon','authenticated','service_role','clave_verifier']) {
    await role(caller)
    await forbidden(rows('update clave_internal.device_envelopes set nonce=nonce where owner_id=$1',[owner]))
    await forbidden(rows('delete from clave_internal.device_envelopes where owner_id=$1',[owner]))
    await db.exec('reset role')
    // SET ROLE seul conserverait les droits de la session d’administration du banc.
    assert.deepEqual(await rows(`select pg_has_role($1::name,'clave_registry_writer','SET') as writer,
      pg_has_role($1::name,'clave_verifier','SET') as verifier`,[caller]),
      [{ writer: false, verifier: caller === 'clave_verifier' }])
    if (process.argv.includes('--postgres')) {
      await db.exec('set session authorization ' + caller)
      await forbidden(rows('set role clave_registry_writer'))
      await db.exec('reset session authorization')
    }
  }
  await role('clave_registry_writer')
  for (const column of ['owner_id','vault_id','recipient']) {
    await forbidden(rows('update clave_internal.device_envelopes set ' + column + '=' + column + ' where owner_id=$1',[owner]))
  }
  assert.deepEqual(await rows('select owner_id from clave_internal.device_envelopes'), [{owner_id:owner}])
  assert.deepEqual(await rows('update clave_internal.device_envelopes set nonce=nonce where owner_id=$1 returning 1',[accountB]), [])
  assert.deepEqual(await rows('delete from clave_internal.device_envelopes where owner_id=$1 returning 1',[accountB]), [])
  await db.exec('reset role; begin')
  // Rendre la cible du deuxième compte éligible à la suppression, pour isoler
  // le filtrage par propriétaire de la protection spécifique aux appareils actifs.
  await rows('update clave_internal.devices set revoked_at=clock_timestamp(),device_role=null where owner_id=$1',[accountB])
  await role('clave_registry_writer')
  assert.deepEqual(await rows('delete from clave_internal.device_envelopes where owner_id=$1 returning 1',[accountB]), [])
  await rows("select set_config('request.jwt.claims',$1,true)", [JSON.stringify({sub:accountB,is_anonymous:false})])
  assert.equal((await rows('delete from clave_internal.device_envelopes where owner_id=$1 returning 1',[accountB])).length, 1)
  await db.exec('rollback; reset role')
  console.log('Droits par colonne, propriétaires des fonctions, isolation et politiques restrictives vérifiés.')
}

async function audit(db, hardened) {
  const rows = async (q, args) => (await db.query(q, args)).rows
  const role = async name => {
    await db.exec('reset role; set role ' + name)
    await rows("select set_config('request.jwt.claims',$1,false)", [JSON.stringify({ sub: owner, is_anonymous: false })])
  }
  const append = packet => rows('select clave_internal.registry_append($1,$2,$3,$4,$5,$6)',
    [project, vault, uuid(packet.entry.change.actor), packet.hash, JSON.stringify(packet.entry),
      packet.envelopes ? JSON.stringify(packet.envelopes) : null])
  await db.exec(await file('./hosted.sql'))
  for (const migration of [migrations.vault, migrations.devices]) {
    await db.exec('begin;\n' + await migrations.sql(migration) + '\ncommit;')
  }
  await seed(db, owner, vault)
  await seed(db, accountB, vaultB)
  await db.exec(`create table public.touches (op text, compte uuid, coffre uuid, cible uuid);
    create function public.observe_batch() returns trigger language plpgsql security definer set search_path = ''
    as $$ begin
      insert into public.touches values (tg_op,coalesce(new.owner_id,old.owner_id),
        coalesce(new.vault_id,old.vault_id),coalesce(new.recipient,old.recipient));
      return null;
    end $$;
    create trigger witness after insert or update or delete on clave_internal.device_envelopes
      for each row execute function public.observe_batch();`)
  const observe = async (label, expected) => {
    await db.exec('reset role')
    const actions = await rows('select * from public.touches')
    assert.ok(actions.every(a => a.compte === owner && a.coffre === vault && [admin,other].includes(a.cible)))
    assert.deepEqual(actions.map(a => a.op + (a.cible === admin ? ':A' : ':B')).sort(), expected)
    console.log(label, expected.join(', '))
  }
  const snapshot = async () => {
    const state = []
    for (const t of ['device_heads','devices','device_requests','device_entries','device_envelopes','public.clave_vaults']) {
      const table = t.includes('.') ? t : 'clave_internal.' + t
      state.push(await rows('select row_to_json(r) as v from ' + table + ' r order by row_to_json(r)::text'))
    }
    return state
  }
  const control = await snapshot()
  // Appliquer sur un registre déjà peuplé. Aucun appel de fonction à l’installation.
  const script = await migrations.sql(hardened ? migrations.transactions : migrations.previous)
  await db.exec('begin;\n' + script + '\ncommit;')
  assert.deepEqual(await snapshot(), control)
  if (hardened) await checkPrivileges(db, rows, role)
  await db.exec('begin')
  await role('clave_registry_writer')
  const affected = await rows('delete from clave_internal.device_envelopes where owner_id=$1 and vault_id=$2 returning 1',[owner,vault])
  assert.equal(affected.length,hardened ? 0 : 1)
  await db.exec('rollback; reset role')
  assert.deepEqual(await snapshot(),control)
  await role('clave_verifier')
  await append(request)
  await append(approval)
  await observe('Approbation',hardened ? ['INSERT:B','UPDATE:A'] : ['DELETE:A','INSERT:A','INSERT:B'])
  const before = await snapshot()
  await db.exec(`begin;
    create function public.fail_late() returns trigger language plpgsql as $$
    begin raise exception 'Arrêt de test' using errcode = 'P7001'; end $$;
    create trigger fail_final before update of seq on clave_internal.device_heads
      for each row execute function public.fail_late();`)
  await role('clave_verifier')
  await assert.rejects(append(rotation), e => e.code === 'P7001')
  await db.exec('rollback; reset role')
  assert.deepEqual(await snapshot(),before)
  await role('clave_verifier')
  await append(rotation)
  await observe('Cumul après révocation',hardened ? ['DELETE:A','INSERT:B','UPDATE:A','UPDATE:B']
    : ['DELETE:A','DELETE:A','DELETE:B','INSERT:A','INSERT:B','INSERT:B'])
  const after = await snapshot()
  assert.deepEqual(after[5],control[5])
  for (let i=0;i<5;i++) {
    assert.deepEqual(after[i].filter(r=>r.v.owner_id===accountB),control[i].filter(r=>r.v.owner_id===accountB))
  }
}

for (const hardened of [false,true]) {
  const { db, close } = await localDatabase(process.argv.includes('--postgres'))
  try {
    console.log(hardened ? 'Correction intégrée' : 'Original archivé')
    await audit(db, hardened)
    console.log('Droits, annulation tardive, second compte et coffres synthétiques vérifiés.')
  } finally {
    await close()
  }
}
