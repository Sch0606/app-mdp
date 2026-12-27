// Même unité que Rust et Supabase Auth pour les nouveaux mots de passe.
// La connexion doit continuer à accepter les anciens identifiants.
export function cloudPasswordError(value, signup) {
  if (typeof value !== 'string' || /[\uD800-\uDFFF]/u.test(value)) {
    return 'Le mot de passe Cloud contient un caractère non valide.'
  }
  if (/[\r\n]/.test(value)) return 'Saisissez le mot de passe Cloud sur une seule ligne.'
  const maxBytes = signup ? 72 : 4096
  if (value.length > maxBytes || new TextEncoder().encode(value).length > maxBytes) {
    return `Le mot de passe Cloud dépasse ${maxBytes} octets. Certains caractères occupent plusieurs octets.`
  }
  if (signup && ([...value].length < 12 || /^\p{White_Space}+$/u.test(value))) {
    return 'Utilisez au moins 12 caractères sur une ligne, avec au moins un caractère autre qu’un espace.'
  }
  return value ? '' : 'Saisissez votre mot de passe Cloud.'
}
