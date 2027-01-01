// Piloté uniquement par le test Rust real_email. Utiliser deux alias jetables.
import { randomBytes } from 'node:crypto'
import { createInterface } from 'node:readline'
import { chromium, expect } from '@playwright/test'

const port = process.env.CLAVE_RECETTE_PORT
const ticket = process.env.CLAVE_RECETTE_TICKET
delete process.env.CLAVE_RECETTE_TICKET
delete process.env.CLAVE_SUPABASE_PUBLISHABLE_KEY
if (process.env.CLAVE_RECETTE_EMAIL !== 'oui' || !/^\d{4,5}$/.test(port) || !/^[a-f0-9]{64}$/.test(ticket)) {
  throw new Error('Démarrez cette recette depuis le test Rust du portail.')
}

// Aucun mot de passe, code, ticket, contenu de page ou journal de requête
// dans les traces. L’entrée du terminal reste masquée pendant la recette.
if (process.stdin.isTTY) process.stdin.setRawMode(true)
const input = createInterface({ input: process.stdin, terminal: false })
const lines = input[Symbol.asyncIterator]()
async function read(step, pattern) {
  console.log('ATTENTE', step)
  const { value } = await lines.next()
  if (!value || !pattern.test(value)) throw new Error('Entrée de recette invalide.')
  return value
}

let browser
let stage = 'lancement'
try {
  const origin = 'http://127.0.0.1:' + port
  const withCaptcha = Boolean(process.env.CLAVE_TURNSTILE_SITE_KEY)
  const timeout = withCaptcha ? 195000 : 25000
  // La personne qui réalise la recette répond au défi dans le cadre du portail.
  browser = await chromium.launch({ headless: !withCaptcha })
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin === origin) return route.continue()
    if (withCaptcha && route.request().frame() !== page.mainFrame() &&
        (url.origin === 'https://challenges.cloudflare.com' ||
         (url.origin === 'http://localhost:' + port && ['/turnstile', '/turnstile.js'].includes(url.pathname)))) {
      return route.continue()
    }
    return route.abort()
  })
  page.setDefaultTimeout(25000)
  const click = name => page.getByRole('button', { name, exact: true }).click()
  const profile = page.locator('aside dd')
  const alerts = page.getByRole('alert')
  const code = page.locator('#cloud-verification-code')
  const password = randomBytes(32).toString('base64url') + 'aA9!'
  const fill = async email => {
    await page.getByLabel('Adresse e-mail', { exact: true }).fill(email)
    await page.getByLabel('Mot de passe Cloud', { exact: true }).fill(password)
  }
  const confirm = async (label, field) => {
    const digits = await read(label, /^\d{6}$/)
    await field.fill(digits)
  }
  await page.goto(origin + '/#port=' + port + '&ticket=' + ticket)
  await page.getByRole('tab', { name: 'Inscription' }).click()
  const alias = /^[^@\s+]+\+clave-[a-z0-9]{8,32}@[a-z0-9.-]+\.[a-z]+$/i
  const from = await read('ADRESSE_ACTUELLE', alias)
  const to = await read('NOUVELLE_ADRESSE', alias)
  if (from.toLowerCase() === to.toLowerCase()) throw new Error('Alias identiques.')
  stage = 'inscription'
  await fill(from)
  await click('Créer le compte')
  const signupCode = page.getByLabel('Code de confirmation à 6 chiffres')
  await signupCode.waitFor({ timeout })
  stage = 'confirmation initiale'
  await confirm('INSCRIPTION', signupCode)
  await expect(profile).toHaveText(from, { timeout: 25000 })
  console.log('OK inscription confirmée')
  stage = 'demande de changement'
  await click('Sécurité du compte')
  const section = page.getByRole('region', { name: 'Adresse e-mail du compte' })
  await section.getByRole('button', { name: 'Modifier' }).click()
  await page.getByLabel('Nouvelle adresse e-mail').fill(to)
  await click('Envoyer les codes')
  await page.getByRole('heading', { name: 'Confirmer l’adresse actuelle' }).waitFor()
  stage = 'code actuel'
  await confirm('CODE_ACTUEL', code)
  await page.getByRole('heading', { name: 'Confirmer la nouvelle adresse' }).waitFor()
  await expect(profile).toHaveText(from)
  console.log('OK premier code validé, adresse inchangée')
  stage = 'nouveau code'
  await confirm('CODE_NOUVEAU', code)
  await expect(profile).toHaveText(to, { timeout: 25000 })
  await expect(section).toContainText(to)
  await expect(alerts).toHaveCount(0)
  console.log('OK second code validé, profil actualisé')
  stage = 'reconnexion'
  await click('Se déconnecter sur cet appareil')
  await fill(to)
  await click('Se connecter')
  await expect(profile).toHaveText(to, { timeout })
  await click('Sécurité du compte')
  await expect(section).toContainText(to)
  await expect(clickableValidation()).toBeEnabled({ timeout: 25000 })
  await click('Se déconnecter sur cet appareil')
  await page.getByRole('tab', { name: 'Connexion' }).waitFor()
  console.log('OK reconnexion avec la nouvelle adresse et déconnexion')

  function clickableValidation() {
    return page.getByRole('button', { name: 'Activer', exact: true })
  }
} catch (error) {
  // Les erreurs Playwright incluent parfois les valeurs saisies ou l’URL complète.
  console.error('Échec de la recette à l’étape', stage, error.name)
  process.exitCode = 1
} finally {
  input.close()
  if (process.stdin.isTTY) process.stdin.setRawMode(false)
  process.stdin.pause()
  await browser?.close()
}
