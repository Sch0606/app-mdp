import { tauri } from './tauri.js'

let generation = 0

export function invalidateSecrets() {
  generation += 1
}

export function targetOf(entry) {
  return { categorie: entry.category, index: entry.index, reference: entry.reference }
}

// Une réponse déjà en vol ne peut plus alimenter l’interface après verrouillage.
async function readInSession(command, args) {
  const request = generation
  const result = await tauri.invoke(command, args)
  if (request !== generation) throw new Error('Le coffre a été verrouillé.')
  return result
}

export function readField(command, entry, explicitCode = false) {
  const args = { cible: targetOf(entry) }
  if (command === 'generer_totp' && explicitCode) args.demande = true
  return readInSession(command, args)
}

export function readTotpPreviews(entries) {
  return readInSession('generer_codes_totp', { cibles: entries.map(targetOf) })
}
