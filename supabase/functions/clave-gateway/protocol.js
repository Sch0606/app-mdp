// Encodage exact des structures serde v1. Le JSON compact et ordonné est
// obligatoire sur le fil, avant toute conversion jsonb par PostgreSQL.
const suite = 'clave/device/v1/p256-sha256/mlkem768/hkdf-sha256/aes256gcm'
const encoder = new TextEncoder()
export const encode = (domain, value) => encoder.encode(JSON.stringify([suite, domain, value]))
export const digest = async (domain, value) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', encode(domain, value)))]

export function check(condition) {
  if (!condition) throw new Error('Requête refusée')
}

export function fields(obj, names) {
  check(obj && typeof obj === 'object' && !Array.isArray(obj) &&
    JSON.stringify(Object.keys(obj)) === JSON.stringify(names.split(' ')))
}

export function bytes(value, n) {
  check(Array.isArray(value) && value.length === n &&
    value.every(x => Number.isInteger(x) && x >= 0 && x <= 255))
  return value
}

export function id(value) {
  check(typeof value === 'string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value))
  return value.match(/[a-f0-9]{2}/g).map(x => parseInt(x, 16))
}

export function uuid(value) {
  return bytes(value, 16).map(x => x.toString(16).padStart(2, '0')).join('')
    .replace(/^(.{8})(....)(....)(....)(.{12})$/, '$1-$2-$3-$4-$5')
}

function same(a, b) {
  check(JSON.stringify(a) === JSON.stringify(b))
}

async function verify(signing, domain, value, signature) {
  const key = await crypto.subtle.importKey('raw', new Uint8Array(bytes(signing, 65)),
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
  check(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key,
    new Uint8Array(bytes(signature, 64)), encode(domain, value)))
}

function envelope(value) {
  fields(value, 'kem nonce ciphertext')
  bytes(value.kem, 1088)
  bytes(value.nonce, 12)
  bytes(value.ciphertext, 48)
}

function name(value) {
  check(typeof value === 'string' && value.trim() && encoder.encode(value).length <= 80 &&
    !/[\p{Cc}\p{Cs}]/u.test(value))
}

function head(value) {
  fields(value, 'number hash')
  check(Number.isSafeInteger(value.number) && value.number >= 1 && value.number <= 1024)
  bytes(value.hash, 32)
}

export function validate(body) {
  if (body.op === 'bootstrapChallenge') {
    fields(body, 'op commitment')
    check(typeof body.commitment === 'string' && /^[a-f0-9]{64}$/.test(body.commitment))
    return
  }
  if (body.op === 'challenge') {
    fields(body, 'op vault')
    id(body.vault)
    return
  }
  const rotate = body.op === 'append' && Object.hasOwn(body.data ?? {}, 'replacement')
  fields(body, 'op vault actor nonce head data signature' + (body.op === 'publish' || rotate ? ' document' : ''))
  id(body.vault)
  id(body.actor)
  id(body.nonce)
  bytes(body.signature, 64)
  if (body.op === 'bootstrap') {
    same(body.head, { number: 0, hash: Array(32).fill(0) })
    fields(body.data, 'entry distribution')
    fields(body.data.entry, 'change batch signature')
    fields(body.data.entry.change, 'parent at actor epoch action')
    fields(body.data.entry.change.action, 'Create')
    return
  }
  head(body.head)
  if (body.op === 'publish' || body.op === 'pull' || rotate) {
    const write = body.op !== 'pull'
    const metadata = rotate ? body.data.replacement : body.data
    const conditional = !write && Object.hasOwn(metadata ?? {}, 'known')
    fields(metadata, write ? 'epoch base revision digest' : conditional ? 'epoch known' : 'epoch')
    if (conditional) {
      fields(metadata.known, 'revision digest')
      const { revision, digest } = metadata.known
      check(typeof revision === 'string' && /^[1-9][0-9]{0,18}$/.test(revision) &&
        BigInt(revision) <= 9223372036854775807n && typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest))
    }
    const { epoch, base, revision, digest } = metadata
    check(Number.isSafeInteger(epoch) && epoch > 0)
    if (write) {
      for (const n of [base, revision]) {
        check(typeof n === 'string' && /^(0|[1-9][0-9]{0,18})$/.test(n) && BigInt(n) <= 9223372036854775807n)
      }
      check(BigInt(base) + 1n === BigInt(revision) && typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest))
      check(typeof body.document === 'string' && body.document.length <= 5592408 &&
        (body.document.length < 5592408 || body.document.endsWith('==')))
    }
    if (!rotate) return
  }
  if (body.op === 'point') {
    check(typeof body.data === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.data))
    check(new Date(body.data).toISOString().slice(0, 10) === body.data)
  } else if (body.op === 'append') {
    fields(body.data, 'entry distribution challenge' + (rotate ? ' replacement' : ''))
    const { entry } = body.data
    fields(entry, 'change batch signature')
    fields(entry.change, 'parent at actor epoch action')
    const kind = Object.keys(entry.change.action)[0]
    if (rotate) check(kind === 'Revoke' && body.data.replacement.epoch === entry.change.epoch)
    check(['Request', 'Refuse', 'Grant', 'Rename', 'Revoke', 'Promote', 'Demote'].includes(kind))
    fields(entry.change.action, kind)
    if (kind === 'Grant') return uuid(entry.change.action.Grant.candidate)
  } else {
    check(['history', 'batch', 'points', 'activity'].includes(body.op) && body.data === null)
  }
}

export function transport(scope, session, body) {
  return ['POST', '/clave-gateway', scope, session, body.actor, body.nonce,
    body.head, body.op, body.data]
}

// Le compte n’a pas encore de tête. L’empreinte recalculée sur les trois
// éléments publics sera comparée à celle de l’INSERT Auth sous verrou SQL.
export async function authorizeOrigin(scope, session, body, validateKem) {
  const { entry, distribution } = body.data
  const change = entry.change
  const profile = change.action.Create
  fields(profile, 'identity role name platform')
  const identity = profile.identity
  fields(identity, 'id signing receiving')
  same(identity.id, id(body.actor))
  same(change.actor, identity.id)
  same(change.parent, body.head)
  check(profile.role === 'Admin' && ['windows', 'macos', 'linux'].includes(profile.platform))
  name(profile.name)
  check(Number.isSafeInteger(change.at) && change.at > 0 && change.epoch === 1)
  bytes(identity.receiving, 1184)
  check(Array.isArray(distribution) && distribution.length === 1 &&
    Array.isArray(distribution[0]) && distribution[0].length === 2)
  same(distribution[0][0], identity.id)
  envelope(distribution[0][1])
  same(entry.batch, await digest('batch', distribution))
  const signed = [scope, change, entry.batch]
  await verify(identity.signing, 'transport', transport(scope, session, body), body.signature)
  await verify(identity.signing, 'entry', signed, entry.signature)
  await validateKem(new Uint8Array(identity.receiving))
  return { hash: await digest('head', signed), commitment: await digest('signup', identity) }
}

// Les clés actives proviennent de la projection SQL verrouillée du registre.
// Seule une demande sans droit peut s’auto-signer avec une nouvelle identité.
export async function authorize(scope, session, body, state, validateKem) {
  const actor = id(body.actor)
  const proposal = body.op === 'append' ? body.data : null
  const change = proposal?.entry.change
  const action = change?.action
  const kind = action && Object.keys(action)[0]
  const current = { number: Number(state.seq), hash: [...state.head_hash] }
  if (body.op !== 'history') same(body.head, current)
  let signing
  if (kind === 'Request') {
    const data = action.Request
    fields(data, 'profile nonce')
    bytes(data.nonce, 32)
    const p = data.profile
    fields(p, 'identity role name platform')
    fields(p.identity, 'id signing receiving')
    same(p.identity.id, actor)
    check(!state.device_role && Number(state.members) < 64 &&
      ['Admin', 'Member'].includes(p.role) && ['windows', 'macos', 'linux'].includes(p.platform))
    name(p.name)
    signing = p.identity.signing
    bytes(p.identity.receiving, 1184)
  } else {
    check(['Admin', 'Member'].includes(state.device_role))
    if (['points', 'point'].includes(body.op) || (kind && kind !== 'Rename')) {
      check(state.device_role === 'Admin')
    }
    signing = [...state.signing]
  }
  await verify(signing, 'transport', transport(scope, session, body), body.signature)
  if (body.op === 'publish' || body.op === 'pull') check(body.data.epoch === Number(state.epoch))
  if (!proposal) return
  const { entry, distribution, challenge } = proposal
  same(change.actor, actor)
  same(change.parent, current)
  check(Number.isSafeInteger(change.at) && change.at > 0 &&
    change.epoch === Number(state.epoch) + Number(kind === 'Revoke'))
  const signed = [scope, change, entry.batch]
  await verify(signing, 'entry', signed, entry.signature)
  if (kind === 'Request') await validateKem(new Uint8Array(action.Request.profile.identity.receiving))
  if (kind === 'Rename') name(action.Rename)
  if (['Revoke', 'Refuse', 'Promote', 'Demote'].includes(kind)) bytes(action[kind], 16)
  if (kind === 'Grant') {
    const proof = action.Grant
    fields(proof, 'candidate challenge response signature')
    fields(challenge, 'head admin candidate envelope signature')
    same(challenge.head, current)
    same(challenge.admin, actor)
    same(challenge.candidate, proof.candidate)
    envelope(challenge.envelope)
    const context = [scope, current, actor, proof.candidate]
    const fingerprint = await digest('comparison', [context, challenge.envelope])
    same(proof.challenge, fingerprint)
    await verify(signing, 'challenge', fingerprint, challenge.signature)
    await verify([...state.candidate_key], 'answer',
      [current, actor, fingerprint, bytes(proof.response, 32)], proof.signature)
  } else check(challenge === null)
  if (kind === 'Grant' || kind === 'Revoke') {
    check(Array.isArray(distribution) && distribution.length > 0 && distribution.length <= 64)
    let previous = ''
    for (const pair of distribution) {
      check(Array.isArray(pair) && pair.length === 2)
      const recipient = uuid(pair[0])
      check(recipient > previous)
      previous = recipient
      envelope(pair[1])
    }
    same(entry.batch, await digest('batch', distribution))
  } else check(distribution === null && entry.batch === null)
  return { number: current.number + 1, hash: await digest('head', signed) }
}
