// Les archives et les sauvegardes locales ne font jamais partie des migrations
// à appliquer automatiquement. Les bancs qui les comparent les nomment explicitement.
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'

const root = new URL('../../supabase/', import.meta.url)
export const vault = 'migrations/20261220193234_clave_cloud_vaults.sql'
export const devices = 'migrations/20261226184431_clave_device_registry.sql'
export const transactions = 'migrations/20261226192745_clave_device_transactions.sql'
export const gateway = 'migrations/20261226195830_clave_gateway_atomic.sql'
export const previousGateway = 'archives/20261226192907_clave_gateway.sql'
export const backups = 'en_attente/20261226165458_clave_daily_backups.sql'
export const previous = 'archives/20261226144308_clave_device_transactions.sql'

export const sync = 'migrations/20261226222648_clave_vault_sync.sql'
export const realtime = 'migrations/20261226233330_clave_private_realtime.sql'
export const pairing = 'migrations/20261227124056_clave_device_pairing.sql'
export const enrollment = 'migrations/20261228164614_clave_enrollment.sql'
const active = [vault, devices, transactions, gateway, sync, realtime, pairing, enrollment]
const files = (await readdir(new URL('migrations/', root))).filter(f => f.endsWith('.sql')).sort()
assert.deepEqual(files.map(f => 'migrations/' + f), active, 'Ordre ou contenu inattendu du dossier des migrations')
assert.equal(new Set(files.map(f => f.slice(0, 14))).size, files.length)

// Empreintes du SQL de référence en LF. Accepter les fins de ligne de checkout Windows.
const hashes = new Map([
  [enrollment, '0bfc3b2080e1c9074722ee0e6d4aa83a9e0f5f1fdb2e0af38aff96e56a9b0cd1'],
  [pairing, 'a60e6a4401f273cf5071c84175ea0c2b26bf9597b21d28fe160b78a5754a8dec'],
  [realtime, 'af16de06da2ba1ececab0863867d72212df5d7920a5c5cc3f6e83f3630d87c7e'],
  [sync, '46ca74a3ea33814fbf233e3141e94f73e0f42b269bbc2e10301474965c552917'],
  [gateway, 'f75f020d1f00fbec51ee653db732e2c8555aeadd1e4a99627cb08bc803290c84'],
  [previousGateway, 'ef8e8c7cb8adc8fbcc234b194d72e2419f810c4d27175176dadd9fdf5c1e0877'],
  [vault, 'bdfe4a11128a17cb6f051daf1e9bd77050ee48e5b717727a75d859a8b2e4bdec'],
  [devices, '338d3bd7d2488bea41bae48e85c5d5d148b34180bbd0fd2df8df0df401db9348'],
  [transactions, '6dcf1ce43f6b8c4495cbeb4cccc2ce40704623f6078ac84aadd84108d5eb07fd'],
  [previous, '6f48261a582083a8c5b2cbd8d4b7e3327bfdcba351533f99a49de8ff82e8794d'],
])

export async function sql(path) {
  const script = (await readFile(new URL(path, root), 'utf8')).replaceAll('\r\n', '\n')
  if (hashes.has(path)) assert.equal(createHash('sha256').update(script).digest('hex'), hashes.get(path), path)
  return script
}
