// Audit hors ligne du SQL de passerelle. Les deux fichiers d’entrée sont
// exclusivement les vecteurs publics de bootstrap_flow et remote_registry.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { publicVector, uuid } from './publicVector.mjs'
import { localDatabase } from './localDatabase.mjs'
import * as migrations from './migrations.mjs'
import { gateway } from '../../supabase/functions/clave-gateway/gateway.js'
import { encode, id, transport } from '../../supabase/functions/clave-gateway/protocol.js'

const { ml_kem768 } = createRequire(resolve('package.json'))('@noble/post-quantum/ml-kem.js')
const [account, session, vault, data] = JSON.parse(await readFile(process.argv[2], 'utf8'))
const [issue, proof] = data.map(x => JSON.parse(x))
const { scope, root, packets: [initial] } = await publicVector(process.argv[3])
const project = '01a2b39c-5985-74e8-9d0f-1a50a5f3d79c'
const admin = uuid(root.id)
const other = uuid(scope.account)
const otherVault = uuid(scope.vault)
const sameUser = '00000000-0000-4000-8000-000000000088'
const otherSession = '00000000-0000-4000-8000-000000000099'
const claims = { sub: account, session_id: session, aal: 'aal2', is_anonymous: false, exp: 4102444800 }
const { db, close, connect } = await localDatabase(process.argv.includes('--postgres'))
const rows = async (q, args) => (await db.query(q, args)).rows
const send = async (body, client = db, intercept) => {
  const run = gateway({
    project, authenticate: () => claims, validateKem: key => ml_kem768.encapsulate(key).sharedSecret.fill(0),
    connect: () => ({ query: async (q, args) => {
      if (intercept) await intercept(q)
      return client.query(q, args)
    }, end: async () => {} }),
  })
  return run(new Request('https://local.invalid/clave-gateway', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }))
}

async function seed(db, account, id) {
  const { entry, hash, envelopes: [[, env]] } = initial
  await db.query('insert into auth.users values ($1)', [account])
  await db.query("insert into public.clave_vaults values ($1,1,decode('01','hex'))", [account])
  await db.query(`insert into clave_internal.device_heads
    (owner_id,project_id,vault_id,seq,head_hash,epoch,distribution_seq) values ($1,$2,$3,1,$4,1,1)`,
  [account, uuid(scope.project), id, hash])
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

const existing = ['auth.users','auth.sessions','public.clave_vaults','realtime.messages',
  ...['device_heads','devices','device_entries','device_envelopes','device_requests'].map(t => 'clave_internal.' + t)]
async function snapshot(tables = existing) {
  const state = []
  for (const table of tables) {
    state.push(await rows('select row_to_json(t) as v from ' + table + ' t order by row_to_json(t)::text'))
  }
  return state
}

async function setup() {
  if (connect) assert.equal((await rows('show server_version_num'))[0].server_version_num, '170012')
  await db.exec(await readFile(new URL('./hosted.sql', import.meta.url), 'utf8'))
  await db.exec(`create table auth.sessions(id uuid primary key,user_id uuid references auth.users on delete cascade,
    aal text, not_after timestamptz)`)
  for (const name of [migrations.vault,migrations.devices,migrations.transactions]) {
    await db.exec('begin;\n' + await migrations.sql(name) + '\ncommit;')
  }
  await seed(db,other,otherVault)
  await rows("insert into auth.sessions values ($1,$2,'aal2',null)", [otherSession,other])
  const policies = () => rows(`select schemaname,tablename,policyname,roles,cmd,qual,with_check from pg_policies
    where schemaname in ('public','realtime','clave_internal') order by 1,2,3`)
  const acl = () => rows(`select relname,relacl::text,relrowsecurity,relforcerowsecurity from pg_class
    where oid in ('public.clave_vaults'::regclass,'realtime.messages'::regclass,'auth.users'::regclass,
      'auth.sessions'::regclass,'clave_internal.device_envelopes'::regclass) order by relname`)
  const before = await snapshot()
  const original = await policies()
  const originalAcl = await acl()
  await db.exec('begin;\n' + await migrations.sql(migrations.gateway) + '\ncommit;')
  assert.deepEqual(await snapshot(),before)
  assert.deepEqual(await acl(),originalAcl)
  const after = await policies()
  for (const p of original) assert.deepEqual(after.find(a => a.schemaname === p.schemaname &&
    a.tablename === p.tablename && a.policyname === p.policyname),p)
  assert.deepEqual(await rows('select * from clave_internal.device_origins'),[])
  assert.deepEqual(await rows(`select count(*)::int as n from pg_class where relnamespace='clave_internal'::regnamespace
    and relkind='r' and relrowsecurity and relforcerowsecurity`),[{n:8}])
  const functions = await rows(`select proname,pg_get_userbyid(proowner) as owner,prosecdef,proconfig,
    has_function_privilege('clave_verifier',oid,'EXECUTE') as allowed,
    has_function_privilege('anon',oid,'EXECUTE') or has_function_privilege('authenticated',oid,'EXECUTE')
      or has_function_privilege('service_role',oid,'EXECUTE') as exposed
    from pg_proc where pronamespace='clave_internal'::regnamespace and proname in
      ('origin_ticket','inspect_origin','register_origin','issue_challenge','inspect_challenge','lock_challenge','complete_challenge')`)
  assert.equal(functions.length,7)
  assert.deepEqual(await rows(`select has_function_privilege('clave_verifier',
    'clave_internal.registry_append(uuid,uuid,uuid,bytea,jsonb,jsonb)','execute') as direct`),[{direct:false}])
  for (const f of functions) {
    assert.equal(f.owner,'clave_registry_writer')
    assert.ok(f.prosecdef && f.allowed && !f.exposed)
    assert.deepEqual(f.proconfig,['search_path=""'])
  }
  assert.deepEqual(await rows(`select rolname from pg_roles where rolname in ('clave_registry_writer','clave_verifier')
    and (rolcanlogin or rolbypassrls or rolsuper)`),[])
  for (const t of ['origin_challenges','device_challenges']) {
    const table = 'clave_internal.' + t
    assert.deepEqual(await rows(`select count(*)::int as n from pg_constraint where confrelid=$1::regclass`,[table]),[{n:0}])
    for (const r of ['anon','authenticated','service_role','clave_verifier']) {
      assert.deepEqual(await rows(`select has_table_privilege($1::name,$2::text,'DELETE') as allowed`,[r,table]),[{allowed:false}])
    }
  }
  console.log('Installation sur registre peuplé, neuf tables, politiques antérieures et permissions contrôlées.')
  // Dans le banc uniquement, nextval garde la trace de chaque DELETE exécuté,
  // même si une erreur annule ensuite intégralement la transaction.
  await db.exec(`create sequence public.delete_attempts;
    create function public.witness() returns trigger language plpgsql security definer set search_path = ''
      as $$ begin perform nextval('public.delete_attempts'); return null; end $$;
    create trigger witness_origin after delete on clave_internal.origin_challenges
      for each row execute function public.witness();
    create trigger witness_device after delete on clave_internal.device_challenges
      for each row execute function public.witness();`)
  await rows('insert into auth.users values ($1,$2)', [account,JSON.stringify({clave_device_v1:issue.commitment})])
  await rows("insert into auth.sessions values ($1,$2,'aal2',null),($3,$2,'aal2',null)",[session,account,sameUser])
  await rows('update clave_internal.device_origins set vault_id=$1,registered_at=to_timestamp($2) where owner_id=$3',
    [vault,proof.data.entry.change.at,account])
  // L’autre utilisateur préexistait à l’installation. Simuler son origine pour
  // éprouver deux propriétaires, sans prétendre que la migration le rétroinscrit.
  await rows('insert into clave_internal.device_origins(owner_id,vault_id,commitment) values($1,$2,sha256($3))',
    [other,otherVault,Buffer.of(1)])
}

const counter = async () => Number((await rows('select case when is_called then last_value else 0 end as n from public.delete_attempts'))[0].n)
async function race(body, pending) {
  if (!connect) {
    assert.equal((await send(body)).status,200)
    return
  }
  const first = await connect()
  const second = await connect()
  const pid = (await second.query('select pg_backend_pid() as pid')).rows[0].pid
  let signal, release
  const arrived = new Promise(resolve => { signal = resolve })
  const waiting = new Promise(resolve => { release = resolve })
  const a = send(body,first,async q => { if (q === 'commit') { signal(); await waiting } })
  await Promise.race([a.then(() => assert.fail('Première requête interrompue')), arrived])
  const b = send(body,second)
  try {
    let blocked = false
    for (let i=0;i<100 && !blocked;i++) {
      blocked = (await rows('select cardinality(pg_blocking_pids($1)) > 0 as ok',[pid]))[0].ok
      if (!blocked) await new Promise(ok => setTimeout(ok,20))
    }
    assert.ok(blocked)
    // La suppression non validée n’est pas visible sur la troisième connexion.
    assert.equal((await pending()).length,3)
  } finally { release() }
  assert.equal((await a).status,200)
  assert.equal((await b).status,403)
}

// Ne donner à la requête du banc que le nonce partagé par les trois lignes.
// RLS doit isoler le compte et la session même en l’absence des autres filtres.
async function checkScope(table,nonce) {
  await db.exec('begin; set local role clave_registry_writer')
  try {
    await rows("select set_config('request.jwt.claims',$1,true)",[JSON.stringify({...claims,is_anonymous:true})])
    assert.deepEqual(await rows('select owner_id from ' + table),[])
    await rows("select set_config('request.jwt.claims',$1,true)",[JSON.stringify(claims)])
    assert.deepEqual(await rows('delete from ' + table + ' where nonce=$1 returning owner_id,session_id',[nonce]),
      [{ owner_id: account, session_id: session }])
  } finally { await db.exec('rollback') }
}

async function audit(origin) {
  const table = 'clave_internal.' + (origin ? 'origin_challenges' : 'device_challenges')
  const ticket = origin ? issue : {op:'challenge',vault}
  const old = await (await send(ticket)).json()
  const current = await (await send(ticket)).json()
  assert.ok(current.nonce && old.nonce && old.nonce !== current.nonce)
  const nonce = origin ? proof.nonce : current.nonce
  let body = proof
  if (origin) {
    await rows('update clave_internal.origin_challenges set nonce=$1 where owner_id=$2 and session_id=$3',
      [nonce,account,session])
    await rows('insert into clave_internal.origin_challenges(owner_id,session_id,nonce) values($1,$2,$3),($4,$5,$3)',
      [account,sameUser,nonce,other,otherSession])
  } else {
    await rows(`insert into clave_internal.device_challenges(owner_id,vault_id,session_id,nonce)
      values($1,$2,$3,$4),($5,$6,$7,$4)`,[account,vault,sameUser,nonce,other,otherVault,otherSession])
    const keys = await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify'])
    const signing = Buffer.from(await crypto.subtle.exportKey('raw',keys.publicKey))
    await rows('update clave_internal.devices set signing=$1 where owner_id=$2',[signing,account])
    const head = await rows('select head_hash from clave_internal.device_heads where owner_id=$1',[account])
    body = {op:'history',vault,actor:proof.actor,nonce,head:{number:1,hash:[...head[0].head_hash]},data:null}
    const context = {project:id(project),account:id(account),vault:id(vault)}
    body.signature = [...new Uint8Array(await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},
      keys.privateKey,encode('transport',transport(context,session,body))))]
  }
  const pending = () => rows('select * from ' + table + ' order by session_id')
  await checkScope(table,nonce)
  if (origin) {
    // Au moment exact du retrait, les quatre lignes de la racine doivent
    // déjà être visibles sur la connexion qui les a écrites.
    await db.exec(`create function public.root_ready() returns trigger language plpgsql
      security definer set search_path = '' as $$
      begin
        if not exists (select from clave_internal.device_heads h
          join clave_internal.devices d using(owner_id,vault_id)
          join clave_internal.device_entries e using(owner_id,vault_id)
          join clave_internal.device_envelopes v using(owner_id,vault_id)
          where h.owner_id = old.owner_id and d.device_role='Admin' and h.seq=1
            and e.actor=d.device_id and e.seq=1 and v.recipient=d.device_id)
        then raise exception 'Retrait avant la racine'; end if;
        return old;
      end $$;
      create trigger root_ready before delete on clave_internal.origin_challenges
        for each row execute function public.root_ready()`)
  }
  const countBefore = await counter()
  for (const change of ["deadline=clock_timestamp()-interval '1 second'",'nonce=gen_random_uuid()']) {
    await rows('update ' + table + ' set ' + change + ' where owner_id=$1 and session_id=$2',[account,session])
    const saved = await pending()
    assert.equal((await send(body)).status,403)
    assert.equal(await counter(),countBefore)
    assert.deepEqual(await pending(),saved)
    await rows("update " + table + " set nonce=$3,deadline=clock_timestamp()+interval '60 seconds' where owner_id=$1 and session_id=$2",
      [account,session,nonce])
  }
  const before = await pending()
  assert.equal(before.length,3)
  assert.ok(before.every(t => t.nonce === nonce))
  const state = await snapshot([...existing,'clave_internal.device_origins'])
  const bad = structuredClone(body)
  bad.signature[0] ^= 1
  const start = await counter()
  assert.equal((await send(bad)).status,403)
  const attempts = (await counter()) - start
  assert.equal(attempts,0)
  assert.deepEqual(await pending(),before)
  assert.deepEqual(await snapshot([...existing,'clave_internal.device_origins']),state)
  await rows("update auth.sessions set aal='aal1' where id=$1",[session])
  const invalidSession = await counter()
  assert.equal((await send(body)).status,403)
  assert.equal(await counter(),invalidSession)
  assert.deepEqual(await pending(),before)
  await rows("update auth.sessions set aal='aal2' where id=$1",[session])
  assert.deepEqual(await snapshot([...existing,'clave_internal.device_origins']),state)
  if (connect) {
    // Dégradation Auth entre vérification de la preuve et verrouillage SQL.
    const client = await connect()
    let changed = false
    const response = await send(body,client,async q => {
      if (q.includes(origin ? 'register_origin(' : 'lock_challenge(')) {
        await rows("update auth.sessions set aal='aal1' where id=$1",[session])
        changed = true
      }
    })
    assert.ok(changed)
    assert.equal(response.status,403)
    assert.equal(await counter(),invalidSession)
    assert.deepEqual(await pending(),before)
    await rows("update auth.sessions set aal='aal2' where id=$1",[session])
    assert.deepEqual(await snapshot([...existing,'clave_internal.device_origins']),state)
  }
  const failure = await send(body,db,async q => { if (q === 'commit') throw new Error('Interruption du banc') })
  assert.equal(failure.status,503)
  assert.equal(await counter(),invalidSession+1)
  assert.deepEqual(await pending(),before)
  assert.deepEqual(await snapshot([...existing,'clave_internal.device_origins']),state)
  const attemptsBefore = await counter()
  await race(body,pending)
  assert.equal(await counter(),attemptsBefore+1)
  assert.equal((await send(body)).status,403)
  assert.equal(await counter(),attemptsBefore+1)
  assert.deepEqual(await pending(),before.filter(t => t.session_id !== session))
  const after = await snapshot([...existing,'clave_internal.device_origins'])
  for (let i=0;i<state.length;i++) {
    if (origin && [4,5,6,7].includes(i)) {
      assert.equal(after[i].length,state[i].length+1)
      assert.deepEqual(after[i].filter(r=>r.v.owner_id===other),state[i])
    } else assert.deepEqual(after[i],state[i])
  }
  console.log(table, 'signature incorrecte, DELETE observés',attempts,
    'et zéro suppression persistante. RLS, expiration, nonce, session AAL1, coupure, portée, rejeu et données contrôlés.',
    connect ? 'Concurrence vérifiée, une seule validation.' : '')
}

// Une vraie écriture signée. Comparer les tables après chaque incident,
// y compris lorsque le dernier DELETE échoue après modification du registre.
async function auditWrite() {
  const keys = await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify'])
  const signing = Buffer.from(await crypto.subtle.exportKey('raw',keys.publicKey))
  await rows('update clave_internal.devices set signing=$1 where owner_id=$2',[signing,account])
  const scope = {project:id(project),account:id(account),vault:id(vault)}
  const sign = async (domain,value) => [...new Uint8Array(await crypto.subtle.sign(
    {name:'ECDSA',hash:'SHA-256'},keys.privateKey,encode(domain,value)))]
  const {nonce} = await (await send({op:'challenge',vault})).json()
  const [head] = await rows('select head_hash from clave_internal.device_heads where owner_id=$1',[account])
  const parent = {number:1,hash:[...head.head_hash]}
  const change = {parent,at:Math.floor(Date.now()/1000),actor:id(proof.actor),epoch:1,action:{Rename:'Poste renommé'}}
  const entry = {change,batch:null,signature:await sign('entry',[scope,change,null])}
  const body = {op:'append',vault,actor:proof.actor,nonce,head:parent,data:{entry,distribution:null,challenge:null}}
  body.signature = await sign('transport',transport(scope,session,body))
  const state = () => snapshot([...existing,'clave_internal.device_origins',
    'clave_internal.origin_challenges','clave_internal.device_challenges'])
  const pending = () => rows('select * from clave_internal.device_challenges order by session_id')
  const before = await state()
  const start = await counter()
  const reject = async (request,client=db,intercept) => {
    const saved = await state()
    assert.equal((await send(request,client,intercept)).status,403)
    assert.equal(await counter(),start)
    assert.deepEqual(await state(),saved)
  }
  const bad = structuredClone(body)
  bad.data.entry.signature[0] ^= 1
  bad.signature = await sign('transport',transport(scope,session,bad))
  await reject(bad)
  await rows('update clave_internal.devices set device_role=null,revoked_at=now() where owner_id=$1',[account])
  await reject(body)
  await rows("update clave_internal.devices set device_role='Admin',revoked_at=null where owner_id=$1",[account])
  assert.deepEqual(await state(),before)

  if (connect) {
    // Même tête, nouveau rôle après la preuve. Le renommage resterait licite
    // pour un membre, mais l’état signé doit néanmoins être reconfirmé.
    const client = await connect()
    let observed
    const response = await send(body,client,async q => {
      if (!q.includes('complete_challenge(')) return
      await rows("update clave_internal.devices set device_role='Member' where owner_id=$1",[account])
      observed = await state()
    })
    assert.ok(observed)
    assert.equal(response.status,403)
    assert.deepEqual(await state(),observed)
    assert.equal(await counter(),start)
    await rows("update clave_internal.devices set device_role='Admin' where owner_id=$1",[account])
    assert.deepEqual(await state(),before)
  }
  // L’entrée et le nom ont été écrits quand la contrainte de tête échoue.
  await db.exec('alter table clave_internal.device_heads add constraint stop_head check (seq=1)')
  await reject(body)
  await db.exec('alter table clave_internal.device_heads drop constraint stop_head')

  // Simuler l’expiration pendant la mutation, sans réduire la durée réelle
  // de validité ni dépendre d’une temporisation du système de test.
  await db.exec(`create sequence public.expiry_attempts;
    create function public.expire_during_write() returns trigger language plpgsql
    security definer set search_path = '' as $$
    begin
      update clave_internal.device_challenges set deadline=clock_timestamp()-interval '1 second'
        where owner_id=new.owner_id and vault_id=new.vault_id
          and session_id=(auth.jwt()->>'session_id')::uuid;
      if found then perform nextval('public.expiry_attempts'); end if;
      return new;
    end $$;
    create trigger expire_during_write after update on clave_internal.device_heads
      for each row execute function public.expire_during_write()`)
  await reject(body)
  assert.ok((await rows('select is_called from public.expiry_attempts'))[0].is_called)
  await db.exec('drop trigger expire_during_write on clave_internal.device_heads')

  // Refuser le DELETE après une écriture complète, sans lever d’erreur dans
  // le témoin. Seul RETURNING INTO STRICT provoque alors l’annulation.
  await db.exec(`create sequence public.ready_attempts;
    create function public.check_order() returns trigger language plpgsql
    security definer set search_path = '' as $$
    begin
      if not exists (select from clave_internal.device_heads h
        join clave_internal.devices d using(owner_id,vault_id)
        join clave_internal.device_entries e using(owner_id,vault_id)
        where h.owner_id=old.owner_id and h.vault_id=old.vault_id and h.seq=2
          and e.seq=h.seq and e.actor=d.device_id and d.display_name='Poste renommé')
      then raise exception 'Retrait prématuré'; end if;
      perform nextval('public.ready_attempts');
      if tg_nargs = 1 then return null; end if;
      return old;
    end $$;
    create trigger stop_delete before delete on clave_internal.device_challenges
      for each row execute function public.check_order('refuser')`)
  await reject(body)
  assert.ok((await rows('select is_called from public.ready_attempts'))[0].is_called)
  await db.exec(`drop trigger stop_delete on clave_internal.device_challenges;
    create trigger check_order before delete on clave_internal.device_challenges
      for each row execute function public.check_order()`)

  // Suivre le PID PostgreSQL et l’identifiant de transaction, y compris au
  // retour de la vérification Web Crypto et juste avant la coupure simulée.
  const markers = []
  const client = connect ? await connect() : db
  const interrupted = await send(body,client,async q => {
    if (q.includes('inspect_challenge(') || q.includes('complete_challenge(') || q === 'commit') {
      const probe = await client.query('select pg_backend_pid() as pid, pg_current_xact_id()::text as xid')
      markers.push(probe.rows[0])
    }
    if (q === 'commit') throw new Error('Interruption du banc')
  })
  assert.equal(interrupted.status,503)
  assert.equal(markers.length,3)
  assert.deepEqual(markers,[markers[0],markers[0],markers[0]])
  assert.equal(await counter(),start+1)
  assert.deepEqual(await state(),before)
  await race(body,pending)
  assert.equal(await counter(),start+2)
  assert.deepEqual(await rows('select seq::int from clave_internal.device_heads where owner_id=$1',[account]),[{seq:2}])
  assert.deepEqual(await rows('select display_name from clave_internal.devices where owner_id=$1',[account]),
    [{display_name:'Poste renommé'}])
  assert.deepEqual(await rows('select action from clave_internal.device_entries where owner_id=$1 order by seq',[account]),
    [{action:'Create'},{action:'Rename'}])
  assert.equal((await pending()).length,2)
  const after = await state()
  for (const [i,table] of [...existing,'clave_internal.device_origins',
    'clave_internal.origin_challenges','clave_internal.device_challenges'].entries()) {
    if (['clave_internal.device_heads','clave_internal.devices','clave_internal.device_entries'].includes(table)) {
      const unaffected = list => list.filter(r=>r.v.owner_id!==account)
      assert.deepEqual(unaffected(after[i]),unaffected(before[i]))
    } else if (table.endsWith('.device_challenges')) {
      assert.deepEqual(after[i],before[i].filter(r=>r.v.session_id!==session))
    } else assert.deepEqual(after[i],before[i])
  }
  assert.equal((await send(body)).status,403)
  assert.deepEqual(await state(),after)
  console.log('Écriture signée, refus, ordre, retrait impossible, annulation et rejeu vérifiés. Même PID et transaction aux trois étapes.')
}

try {
  await setup()
  await audit(true)
  await audit(false)
  await auditWrite()
} catch (error) {
  console.error(error.code,error.message.slice(0,160),error.stack?.split('\n').filter(l=>l.includes('challengeAudit.mjs:')))
  process.exitCode = 1
} finally {
  await close()
}
