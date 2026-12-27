// Interopérabilité sur des vecteurs publics éphémères produits par le test Rust.
// JSON.stringify n’est utilisé que sur les champs déjà ordonnés par serde.
// Ce banc ne valide ni des JWT ni des paquets arbitraires venant du réseau.
import { createHash, webcrypto } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

const suite = 'clave/device/v1/p256-sha256/mlkem768/hkdf-sha256/aes256gcm'
const bytes = (domain, value) => Buffer.from(JSON.stringify([suite, domain, value]))
export const digest = (domain, value) => createHash('sha256').update(bytes(domain, value)).digest()
export const uuid = id => Buffer.from(id).toString('hex').replace(/^(.{8})(....)(....)(....)(.{12})$/, '$1-$2-$3-$4-$5')
export const head = (scope, entry) => digest('head', [scope, entry.change, entry.batch])
const verify = async (identity, domain, value, signature) => {
  const key = await webcrypto.subtle.importKey('raw', Buffer.from(identity.signing),
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify'])
  return webcrypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key,
    Buffer.from(signature), bytes(domain, value))
}

export async function publicVector(path) {
  const [scope, ...journals] = JSON.parse(await readFile(path, 'utf8'))
  assert.equal(journals.length, 4)
  const entries = journals.at(-1).entries
  const root = entries[0].change.action.Create.identity
  const candidate = entries[1].change.action.Request.profile.identity
  const signers = [root, candidate, root, candidate]
  const packets = []
  for (const [i, entry] of entries.entries()) {
    const { change, signature, batch } = entry
    const signed = [scope, change, batch]
    assert.equal(uuid(change.actor), uuid(signers[i].id))
    assert.equal(change.parent.number, i)
    if (i) assert.ok(Buffer.from(change.parent.hash).equals(packets[i - 1].hash))
    assert.ok(await verify(signers[i], 'entry', signed, signature))
    assert.ok(!await verify(signers[i], 'entry', [scope, { ...change, epoch: 99 }, batch], signature))
    const envelopes = batch && journals[i].envelopes
    if (batch) {
      assert.ok(digest('batch', envelopes).equals(Buffer.from(batch)))
      const altered = structuredClone(envelopes)
      altered[0][1].ciphertext[0] ^= 1
      assert.ok(!digest('batch', altered).equals(Buffer.from(batch)))
    }
    packets.push({ entry, hash: head(scope, entry), envelopes })
  }
  const grant = entries[2].change
  const receipt = grant.action.Grant
  const signed = [grant.parent, grant.actor, receipt.challenge, receipt.response]
  assert.ok(await verify(candidate, 'answer', signed, receipt.signature))
  assert.ok(!await verify(root, 'answer', signed, receipt.signature))
  assert.ok(Date.now() / 1000 - grant.at < 280, 'Recréer le vecteur Rust avant les essais SQL')
  return { scope, root, candidate, packets }
}
