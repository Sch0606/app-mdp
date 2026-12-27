// @deno-types="npm:@types/pg@8.15.5"
import pg from 'npm:pg@8.16.3'
import { ml_kem768 } from 'npm:@noble/post-quantum@0.5.4/ml-kem.js'
import { authentication, beginVerification, gateway, openClient } from './gateway.js'
import { check } from './protocol.js'

const ref = 'bpedafhgfqaqunldmoxi'
const origin = 'https://' + ref + '.supabase.co'
const project = '01a2b39c-5985-74e8-9d0f-1a50a5f3d79c'
const publicKeys = Deno.env.get('SUPABASE_PUBLISHABLE_KEYS')
const apiKey = (publicKeys && JSON.parse(publicKeys).default) || Deno.env.get('SUPABASE_ANON_KEY')
if (!apiKey || Deno.env.get('SUPABASE_URL') !== origin) {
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
  project, connect,
  authenticate: authentication(origin + '/auth/v1', apiKey),
  validateKem: (key: Uint8Array) => {
    ml_kem768.encapsulate(key).sharedSecret.fill(0)
  },
})

// Sonde sans identité, en lecture seule et bornée à une par minute par instance.
// Aucun paramètre ni résultat SQL ne traverse cette route.
async function ready() {
  const db = await connect()
  try {
    await beginVerification(db, true)
    const result = await db.query(`select not exists (
      select from clave_internal.registry_history(null::uuid,null::uuid)
    )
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
  if (request.method !== 'HEAD') return handle(request)
  if (Date.now() - checkedAt > 60000) {
    checkedAt = Date.now()
    available = ready().catch(() => false)
  }
  return new Response(null, { status: await available ? 204 : 503, headers: { 'Cache-Control': 'no-store' } })
})
