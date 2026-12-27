// Spécification exécutable sur des identifiants de versions fictifs.
// Aucun objet de production, accès au coffre, chiffrement ou appel réseau.
import test from 'node:test'
import assert from 'node:assert/strict'

// Une absence peut cacher une purge. Une suppression connue a sa propre version.
function reconcile(base, local, remote) {
  if (!base) return { review: [local, remote] }
  const result = {}
  for (const id of new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)])) {
    const [before, left, right] = [base[id], local[id], remote[id]]
    if (before && (!left || !right)) return { review: [local, remote] }
    if (left === right || right === before) result[id] = left
    else if (left === before) result[id] = right
    else result[id] = { conflict: [left, right] }
  }
  return result
}

test('deux éditions concurrentes du même secret conservent les deux branches', () => {
  const versions = reconcile({ x: 'v1' }, { x: 'v2-A' }, { x: 'v2-B' })
  assert.deepEqual(versions.x.conflict, ['v2-A', 'v2-B'])
  assert.deepEqual(reconcile({ x: 'v1' }, { x: 'v2' }, { x: 'v2' }), { x: 'v2' })
})

test('une suppression se propage uniquement en l’absence de modification concurrente', () => {
  const base = { x: 'v1' }
  const removed = { x: 'suppression-A' }
  assert.deepEqual(reconcile(base, base, removed), removed)
  assert.deepEqual(reconcile(base, removed, { x: 'v2-B' }).x.conflict, ['suppression-A', 'v2-B'])
})

test('les créations et éditions indépendantes convergent quel que soit le premier poste', () => {
  const base = { x: 'x1', y: 'y1' }
  const a = { ...base, x: 'x2', a: 'a1' }
  const b = { ...base, y: 'y2', b: 'b1' }
  const expected = { x: 'x2', y: 'y2', a: 'a1', b: 'b1' }
  assert.deepEqual(reconcile(base, a, b), expected)
  assert.deepEqual(reconcile(base, b, a), expected)
  assert.deepEqual(reconcile({}, { x: 'a' }, { x: 'b' }).x.conflict, ['a', 'b'])
})

test('une base perdue ou un marqueur purgé impose une revue des deux copies', () => {
  const a = { x: 'modification hors ligne' }
  for (const base of [null, { x: 'ancienne version' }]) {
    assert.deepEqual(reconcile(base, a, {}), { review: [a, {}] })
  }
})

// La validation des signatures et des sessions est un prérequis, hors de ce modèle.
function ledger() {
  let head = 'origine'
  const receipts = new Map()
  const active = new Set(['A', 'B'])
  let epoch = 1
  let frozen = false
  return {
    revoke(device) { active.delete(device); frozen = true },
    rotate() { epoch++; frozen = false },
    publish({ device, keyEpoch, operation, parent, digest }) {
      if (!active.has(device) || frozen || keyEpoch !== epoch) return 'refus'
      const id = JSON.stringify([device, operation])
      if (receipts.has(id)) return receipts.get(id) === digest ? 'reçu' : 'refus'
      if (head !== parent) return 'relire'
      head = digest
      receipts.set(id, digest)
      return 'reçu'
    },
  }
}

const first = { device: 'A', keyEpoch: 1, operation: '1', parent: 'origine', digest: 'empreinte-A' }

test('parent unique, accusé perdu et renvoi idempotent sans retour arrière', () => {
  const log = ledger()
  const second = { ...first, device: 'B', digest: 'empreinte-B' }
  assert.equal(log.publish(first), 'reçu')
  assert.equal(log.publish(second), 'relire')
  assert.equal(log.publish({ ...second, parent: first.digest, operation: '2' }), 'reçu')
  assert.equal(log.publish(first), 'reçu')
  assert.equal(log.publish({ ...first, digest: 'autre' }), 'refus')
  assert.equal(log.publish({ ...first, operation: '3', parent: first.digest }), 'relire')
})

test('le retrait bloque les publications pendant la rotation puis exclut le poste hors ligne', () => {
  const log = ledger()
  log.revoke('B')
  assert.equal(log.publish(first), 'refus')
  log.rotate()
  assert.equal(log.publish(first), 'refus')
  assert.equal(log.publish({ ...first, device: 'B', keyEpoch: 2 }), 'refus')
  assert.equal(log.publish({ ...first, keyEpoch: 2 }), 'reçu')
})
