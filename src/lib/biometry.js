// Nom affiché du déverrouillage rapide selon le type renvoyé par le backend.
// Sur macOS : « TouchID » (Touch ID, mot de passe du Mac en secours) ou
// « MacPassword » (Mac sans Touch ID utilisable : mot de passe de session).
export function biometryMethodLabel(biometryType = '') {
  if (/touch.?id/i.test(biometryType)) return 'Touch ID ou le mot de passe du Mac'
  if (/mac.?password/i.test(biometryType)) return 'le mot de passe du Mac'
  if (/windows|hello/i.test(biometryType)) return 'Windows Hello'
  return ''
}

// Titre court pour les réglages.
export function biometryMethodTitle(biometryType = '') {
  if (/touch.?id/i.test(biometryType)) return 'Touch ID ou mot de passe du Mac'
  if (/mac.?password/i.test(biometryType)) return 'Mot de passe du Mac'
  if (/windows|hello/i.test(biometryType)) return 'Windows Hello'
  return 'Déverrouillage natif'
}
