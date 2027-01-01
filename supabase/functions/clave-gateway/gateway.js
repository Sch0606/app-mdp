import { Buffer } from 'node:buffer'
import { authorize, authorizeOrigin, check, id, validate } from './protocol.js'

const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
const denied = status => Response.json({ erreur: 'Requête refusée.' }, { status, headers })

async function input(request) {
  const url = new URL(request.url)
  check(request.method === 'POST' && !url.search && ['/clave-gateway', '/functions/v1/clave-gateway'].includes(url.pathname))
  const media = request.headers.get('content-type')
  const publication = media === 'application/vnd.clave.sync+json'
  check(publication || /^application\/json(?:;\s*charset=utf-8)?$/i.test(media))
  const maxBytes = publication ? 5592408 + 512 * 1024 : 512 * 1024
  const declared = Number(request.headers.get('content-length'))
  check(!request.headers.has('content-encoding') && Number.isSafeInteger(declared) && declared >= 0)
  const oversized = declared > maxBytes
  const reader = request.body.getReader()
  // Sous Deno, répondre avant de lire le corps peut couper le transport du 400.
  // Si le refus est déjà acquis, jeter au plus jusqu’au premier bloc en excès
  // et interrompre un envoi lent après 100 ms, sans décoder ni conserver le corps.
  const timer = oversized ? setTimeout(() => reader.cancel().catch(() => {}), 100) : null
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  let raw = ''
  let size = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      check(size <= maxBytes)
      if (!oversized) raw += decoder.decode(value, { stream: true })
    }
    check(!oversized)
    raw += decoder.decode()
  } finally {
    if (timer !== null) clearTimeout(timer)
    await reader.cancel()
  }
  const body = JSON.parse(raw)
  check(!publication || body.op === 'publish' || (body.op === 'append' && body.data?.replacement))
  // Rejeter en particulier les clés dupliquées et les nombres arrondis.
  check(JSON.stringify(body) === raw)
  return { body, candidate: validate(body) }
}

export function authentication(authURL, apiKey, send = fetch, { emailSync = false, deletion = false, onUser } = {}) {
  return async request => {
    const bearer = request.headers.get('authorization')
    check(bearer?.length <= 8192 && /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(bearer))
    // Seul Auth valide le jeton complet. Aucun en-tête entrant n’est relayé
    // en dehors de ce Bearer, aucune redirection vers une origine tierce.
    const response = await send(authURL + '/user', {
      headers: { apikey: apiKey, Authorization: bearer },
      redirect: 'error', signal: AbortSignal.timeout(5000),
    })
    check(response.ok)
    const user = await response.json()
    const c = JSON.parse(Buffer.from(bearer.split('.')[1], 'base64url').toString('utf8'))
    id(user.id)
    id(c.session_id)
    const factors = user.factors ?? []
    const email = emailSync && c.aal === 'aal1' && Array.isArray(factors) &&
      !factors.some(f => f.status === 'verified')
    check(user.id === c.sub && user.is_anonymous === false && user.email_confirmed_at &&
      (email || (Array.isArray(factors) && factors.some(f => f.factor_type === 'totp' && f.status === 'verified'))) &&
      c.iss === authURL && c.role === 'authenticated' && c.aud === 'authenticated' &&
      c.is_anonymous === false && Number.isSafeInteger(c.exp) && c.exp > Date.now() / 1000 &&
      (email || c.aal === 'aal2') && Array.isArray(c.amr) &&
      (c.amr.some(a => a.method === 'password') || (deletion && c.amr.some(a => a.method === 'otp'))) && (email || c.amr.some(a => a.method === 'totp')) &&
      !c.amr.some(a => a.method === 'recovery'))
    onUser?.(user)
    return { sub: user.id, session_id: c.session_id, aal: c.aal, is_anonymous: false, exp: c.exp }
  }
}

async function execute(db, project, claims, body, candidate, validateKem) {
  // Le même pg.Client est conservé depuis BEGIN jusqu’à COMMIT ou ROLLBACK.
  // La vérification locale n’ouvre aucune autre connexion.
  const rows = async (sql, args) => (await db.query(sql, args)).rows
  if (body.op === 'bootstrapChallenge') {
    const [ticket] = await rows('select * from clave_internal.origin_ticket($1)',
      [Buffer.from(body.commitment, 'hex')])
    return { vault: ticket.vault, nonce: ticket.nonce, at: Number(ticket.at) }
  }
  const scope = { project: id(project), account: id(claims.sub), vault: id(body.vault) }
  const pair = [project, body.vault]
  if (body.op === 'bootstrap') {
    const [ticket] = await rows('select clave_internal.inspect_origin($1,$2,$3) as valid',
      [...pair, body.nonce])
    check(ticket.valid === true)
    const { hash, commitment } = await authorizeOrigin(scope, claims.session_id, body, validateKem)
    const [result] = await rows('select clave_internal.register_origin($1,$2,$3,$4,$5,$6,$7,$8) as seq',
      [...pair, body.nonce, Buffer.from(commitment), body.actor, Buffer.from(hash),
        JSON.stringify(body.data.entry), JSON.stringify(body.data.distribution)])
    check(Number(result.seq) === 1)
    return { number: 1, hash }
  }
  if (body.op === 'challenge') {
    const [result] = await rows('select clave_internal.issue_challenge($1,$2) as nonce', pair)
    return result
  }
  const context = [...pair, body.nonce, body.actor, candidate ?? null]
  const [state] = await rows(
    'select s.*,to_jsonb(s) as observed from clave_internal.inspect_challenge($1,$2,$3,$4,$5) s', context)
  const next = await authorize(scope, claims.session_id, body, state, validateKem)
  const replacement = body.op === 'append' && body.data.replacement
  if (body.op === 'pull' || body.op === 'publish' || replacement) {
    const { epoch, base, revision, digest } = replacement || body.data
    let document = null
    if (body.op !== 'pull') {
      document = Buffer.from(body.document, 'base64')
      check(document.length >= 81 && document.length <= 4194304 && document.toString('base64') === body.document)
      check(document.subarray(0, 4).equals(Buffer.from('CLS6')) &&
        document.readBigUInt64BE(4) === BigInt(epoch) && document.readBigUInt64BE(12) === BigInt(revision))
      check(Buffer.from(await crypto.subtle.digest('SHA-256', document)).toString('hex') === digest)
    }
    // La condition signée limite uniquement la réponse. La transaction
    // conserve les mêmes contrôles et consomme le défi, même sans changement.
    const known = body.op === 'pull' ? body.data.known : null
    const [result] = await rows(
      `select revision, digest, conflict,
         case when revision = $12::text and digest = $13::text then null else document end as document
       from clave_internal.sync_vault($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [...pair, body.nonce, body.actor, JSON.stringify(state.observed), replacement ? 'rotate' : body.op,
        base ?? null, revision ?? null, epoch, digest ? Buffer.from(digest, 'hex') : null, document,
        known?.revision ?? null, known?.digest ?? null])
    if (result.conflict) return { conflict: true }
    if (!replacement) return { revision: result.revision, digest: result.digest,
      document: result.document ? Buffer.from(result.document).toString('base64') : null }
  }
  // La projection vient du serveur, jamais de la requête HTTP. La comparer
  // sous verrou après vérification empêche une décision sur un état périmé.
  const proof = [...context, JSON.stringify(state.observed)]
  const complete = async (hash, entry, batch) => {
    const [result] = await rows(
      'select clave_internal.complete_challenge($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) as seq',
      [...proof, body.op, hash, entry, batch])
    check(Number(result.seq) === (next?.number ?? Number(state.seq)))
  }
  if (body.op === 'append') {
    const { entry, distribution } = body.data
    await complete(Buffer.from(next.hash), JSON.stringify(entry),
      distribution === null ? null : JSON.stringify(distribution))
    return next
  }
  // Ne restituer aucune donnée avant vérification du résultat et COMMIT.
  await rows('select clave_internal.lock_challenge($1,$2,$3,$4,$5,$6)', proof)
  const result = await readOperation(rows, pair, body)
  await complete(null, null, null)
  return result
}

async function readOperation(rows, pair, body) {
  const args = [...pair, body.actor, Buffer.from(body.head.hash)]
  switch (body.op) {
    case 'history': {
      const history = await rows('select seq,head_hash,entry from clave_internal.registry_history($1,$2) order by seq', pair)
      check(args[3].equals(history[body.head.number - 1].head_hash))
      return { entries: history.map(row => row.entry) }
    }
    case 'batch': {
      const batch = await rows('select * from clave_internal.registry_batch($1,$2,$3,$4) order by recipient', args)
      check(batch.length > 0)
      return { envelopes: batch.map(e => [id(e.recipient), {
        kem: [...e.kem], nonce: [...e.nonce], ciphertext: [...e.ciphertext],
      }]) }
    }
    case 'activity': {
      const activity = await rows('select * from clave_internal.device_activity($1,$2,$3,$4)', args)
      return { activity: activity.map(row => [id(row.device), Number(row.synced)]) }
    }
    case 'points':
    case 'point': {
      const points = await rows(`select day_utc::text,created_at,revision::text,epoch::text,format,size_bytes,
        encode(digest,'hex') as sha256,verified_at,document
        from clave_internal.read_points($1,$2,$3,$4,$5) order by day_utc desc`, [...args, body.data])
      if (body.op === 'point') check(points.length === 1)
      return { points: points.map(p => ({ ...p, document: p.document ? Buffer.from(p.document).toString('base64') : null })) }
    }
    default: throw new Error('Opération inconnue')
  }
}

// Tant que connect() n’a pas réussi, ni la sonde ni le gestionnaire HTTP
// ne disposent du client pour le fermer dans leur bloc finally.
export async function openClient(db) {
  try {
    await db.connect()
    return db
  } catch {
    await db.end().catch(() => {})
    throw new Error('Connexion PostgreSQL indisponible.')
  }
}

// Aucune donnée fournie par l’appelant avant confirmation du rôle et de ses
// droits effectifs. Un défaut de configuration ferme aussi la sonde de santé.
export async function beginVerification(db, readOnly = false) {
  await db.query(readOnly ? 'begin read only' : 'begin')
  await db.query('set local role clave_verifier')
  await db.query("set local statement_timeout = '5s'")
  await db.query("set local idle_in_transaction_session_timeout = '8s'")
  const { rows } = await db.query(`select current_user = 'clave_verifier'
    and not has_function_privilege(current_user,
      'clave_internal.registry_append(uuid,uuid,uuid,bytea,jsonb,jsonb)','execute')
    and not pg_has_role(current_user,'clave_registry_writer','SET')
    and not exists (select from pg_roles where rolname=current_user and (rolsuper or rolbypassrls))
    and not has_schema_privilege(current_user,'clave_internal','CREATE')
    and not has_table_privilege(current_user,'public.clave_vaults','INSERT,UPDATE,DELETE,TRUNCATE')
    and not has_any_column_privilege(current_user,'public.clave_vaults','INSERT,UPDATE')
    and not exists (
      select from pg_class where relnamespace='clave_internal'::regnamespace and relkind='r'
        and (not relrowsecurity or not relforcerowsecurity
          or has_table_privilege(current_user,oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
          or has_any_column_privilege(current_user,oid,'SELECT,INSERT,UPDATE'))
    ) as restricted`)
  check(rows[0]?.restricted === true)
}

export function gateway({ project, authenticate, connect, validateKem, backups = false }) {
  return async request => {
    let packet
    try {
      packet = await input(request)
      check(backups || !['points', 'point'].includes(packet.body.op))
    } catch {
      return denied(400)
    }
    let claims
    try {
      claims = await authenticate(request)
      const change = packet.body.op === 'append' && packet.body.data.entry.change.action
      if (change && ('Promote' in change || 'Demote' in change)) check(claims.aal === 'aal2')
    } catch {
      return denied(401)
    }
    let db
    let committing = false
    try {
      db = await connect()
      await beginVerification(db)
      await db.query("select set_config('request.jwt.claims',$1,true)", [JSON.stringify(claims)])
      const result = await execute(db, project, claims, packet.body, packet.candidate, validateKem)
      const reply = 'conflict' in result ? denied(409) : Response.json(result, { headers })
      committing = true
      await db.query('commit')
      return reply
    } catch (error) {
      // Ne jamais journaliser l’erreur du pilote, le corps ou le JWT.
      if (db) await db.query('rollback').catch(() => {})
      // Si l’accusé de validation est perdu, la décision est incertaine.
      // Le poste doit relire la chaîne avant de proposer une nouvelle action.
      if (committing) {
        const code = packet.body.op === 'publish' || packet.body.data?.replacement ? 'uncertain_commit' : undefined
        return Response.json({ error_code: code, erreur: 'Résultat incertain. Vérifiez l’état avant de réessayer.' },
          { status: 503, headers })
      }
      if (['publish', 'pull'].includes(packet.body.op) && error?.code === 'P0001' &&
        ['Défi refusé', 'Défi expiré'].includes(error.message)) return denied(410)
      return denied(db ? 403 : 503)
    } finally {
      if (db) await db.end().catch(() => {})
    }
  }
}
