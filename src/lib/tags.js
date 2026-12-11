// Teinte stable d'une étiquette : la même étiquette garde la même couleur partout
// (liste, fiche, filtres), sans rien stocker dans le coffre.
export const TAG_TONES = 6

export function tagTone(tag = '') {
  let hash = 0
  for (const char of String(tag).toLowerCase()) hash = (hash * 31 + char.codePointAt(0)) >>> 0
  return hash % TAG_TONES
}
