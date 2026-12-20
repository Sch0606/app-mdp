// Les identifiants sont enregistrés dans le coffre. L’ordre correspond aux
// jetons --tag-0 à --tag-5 des thèmes clair et sombre.
export const TAG_COLORS = [
  { id: 'green', label: 'Vert' },
  { id: 'blue', label: 'Bleu' },
  { id: 'orange', label: 'Orange' },
  { id: 'purple', label: 'Violet' },
  { id: 'pink', label: 'Rose' },
  { id: 'olive', label: 'Olive' },
]
export const TAG_TONES = TAG_COLORS.length

export function tagTone(tag = '', color = null) {
  const tone = TAG_COLORS.findIndex(option => option.id === color)
  if (tone >= 0) return tone
  // En mode automatique, conserver la teinte historique dérivée du nom.
  let hash = 0
  for (const char of String(tag).toLowerCase()) hash = (hash * 31 + char.codePointAt(0)) >>> 0
  return hash % TAG_TONES
}
