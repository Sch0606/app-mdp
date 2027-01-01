// @deno-types="npm:@types/pg@8.15.5"
import pg from 'pg'
import { account } from './account.js'
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js'
import { authentication, beginVerification, gateway, openClient } from './gateway.js'
import { check } from './protocol.js'

const ref = 'bpedafhgfqaqunldmoxi'
const origin = 'https://' + ref + '.supabase.co'
const project = '01a2b39c-5985-74e8-9d0f-1a50a5f3d79c'
const apiKey = JSON.parse(Deno.env.get('SUPABASE_PUBLISHABLE_KEYS') || '{}').default
if (typeof apiKey !== 'string' || !apiKey.startsWith('sb_publishable_') || Deno.env.get('SUPABASE_URL') !== origin) {
  throw new Error('Configuration de la passerelle incomplète.')
}

// Adresse fournie par la plateforme uniquement. Ne relayer aucun paramètre
// de l’URL de connexion pouvant désactiver la validation TLS du pilote.
function connect() {
  const url = new URL(Deno.env.get('SUPABASE_DB_URL') ?? '')
  const user = decodeURIComponent(url.username)
  check(['postgresql:', 'postgres:'].includes(url.protocol) && url.pathname === '/postgres' &&
    ((url.hostname.endsWith('.pooler.supabase.com') && user === 'postgres.' + ref) ||
      (url.hostname === 'db.' + ref + '.supabase.co' && user === 'postgres')))
  const db = new pg.Client({
    host: url.hostname, port: Number(url.port || 5432), database: 'postgres',
    user, password: decodeURIComponent(url.password), ssl: { rejectUnauthorized: true },
    connectionTimeoutMillis: 5000,
  })
  db.on('error', () => { /* Aucun détail du pilote dans les journaux. */ })
  return openClient(db)
}

const handle = gateway({
  project, connect, backups: true,
  authenticate: authentication(origin + '/auth/v1', apiKey, fetch, { emailSync: true }),
  validateKem: (key: Uint8Array) => {
    ml_kem768.encapsulate(key).sharedSecret.fill(0)
  },
})

// Sonde sans identité, en lecture seule et bornée à une par minute par instance.
// Aucun paramètre ni résultat SQL ne traverse cette route.
async function ready() {
  const db = await connect()
  try {
    // Vérifier la planification avant de réduire les droits au rôle de la passerelle.
    // Le rôle de vérification ne doit avoir aucun accès aux tables de Cron.
    await db.query('begin read only')
    await db.query("set local statement_timeout = '5s'")
    const archive = await db.query(`select exists (
      select from cron.job j where j.jobname='clave-v6-daily' and j.active
        and j.database=current_database() and j.schedule='*/15 * * * *'
        and j.command='select * from clave_internal.archive_daily()'
        and has_function_privilege(j.username,'clave_internal.archive_daily()','execute')
        and exists (select from cron.job_run_details d where d.jobid=j.jobid
          and d.status='succeeded' and d.end_time>now()-interval '35 minutes')
    ) and not exists (select from clave_internal.archive_failures)
      and has_table_privilege(current_user,'clave_internal.email_sync','SELECT')
      and has_table_privilege(current_user,'clave_internal.email_sync','INSERT')
      and has_table_privilege(current_user,'clave_internal.email_sync','UPDATE') as ok`)
    if (archive.rows[0]?.ok !== true) return false
    await db.query('rollback')
    await beginVerification(db, true)
    const result = await db.query(`select not exists (
      select from clave_internal.registry_history(null::uuid,null::uuid)
    )
      and not has_any_column_privilege('authenticated','public.clave_vaults','select')
      and not has_any_column_privilege('anon','public.clave_vaults','select')
      and has_function_privilege(current_user,'clave_internal.device_activity(uuid,uuid,uuid,bytea)','execute')
      and has_function_privilege(current_user,'clave_internal.read_points(uuid,uuid,uuid,bytea,date)','execute')
      and has_function_privilege(current_user,'clave_internal.origin_ticket(bytea)','execute')
      and has_function_privilege(current_user,'clave_internal.inspect_origin(uuid,uuid,uuid)','execute')
      and has_function_privilege(current_user,
        'clave_internal.register_origin(uuid,uuid,uuid,bytea,uuid,bytea,jsonb,jsonb)','execute')
      and has_function_privilege(current_user,
        'clave_internal.complete_challenge(uuid,uuid,uuid,uuid,uuid,jsonb,text,bytea,jsonb,jsonb)','execute')
      and has_function_privilege(current_user,'clave_internal.registry_batch(uuid,uuid,uuid,bytea)','execute')
      and has_function_privilege(current_user,'clave_internal.issue_challenge(uuid,uuid)','execute')
      and has_function_privilege(current_user,
        'clave_internal.sync_vault(uuid,uuid,uuid,uuid,jsonb,text,bigint,bigint,bigint,bytea,bytea)','execute')
      and has_function_privilege(current_user,
        'clave_internal.inspect_challenge(uuid,uuid,uuid,uuid,uuid)','execute')
      and has_function_privilege(current_user,
        'clave_internal.lock_challenge(uuid,uuid,uuid,uuid,uuid,jsonb)','execute') as ok`)
    return result.rows[0]?.ok === true
  } finally {
    await db.query('rollback').catch(() => {})
    await db.end().catch(() => {})
  }
}

let checkedAt = 0
let available: Promise<boolean>
Deno.serve(async (request: Request) => {
  if (new URL(request.url).pathname.endsWith('/clave-gateway/account')) {
    const admin = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') || '{}').default
    return account(request, origin + '/auth/v1', apiKey, connect, admin)
  }
  if (request.method !== 'HEAD') return handle(request)
  if (Date.now() - checkedAt > 60000) {
    checkedAt = Date.now()
    available = ready().catch(() => false)
  }
  return new Response(null, { status: await available ? 204 : 503, headers: { 'Cache-Control': 'no-store' } })
})
