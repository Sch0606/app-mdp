import { test, expect } from '@playwright/test'
import { demoVault } from '../../src/dev/demoVault.js'

// Même fond WebGL que pour les parcours du compte dans cloud.spec.js.
test.use({ contextOptions: { reducedMotion: 'reduce' } })

// WebView simulée. Aucun envoi de courriel, appel Supabase ou calcul TOTP.
const email = 'fictif@example.invalid'
const password = 'nouveau-fictif-2026'
const button = (page, name) => page.getByRole('button', { name, exact: true })
const clicks = (page, name) => button(page, name).click()
const code = page => page.locator('#cloud-verification-code')

async function open(page, { dark = true, count = 2, revoked = true } = {}) {
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort())
  await page.addInitScript({ content: `window.demoVault = ${demoVault.toString()}` })
  await page.addInitScript(({ dark, count, revoked }) => {
    localStorage.setItem('clave-dark-mode', String(dark))
    let devices = ['Principal', 'Secours'].slice(0, count).map(name => ({ name, id: name }))
    let pending, expires, phase, connected = false, current = 'ancien'
    window.calls = []
    const invoke = async (command, args) => {
      window.calls.push(command)
      if (window.offline && command.endsWith('_cloud')) throw 'Compte inaccessible.'
      switch (command) {
        case 'auth_status': return { configured: true, unlocked: false, recovery_configured: true }
        case 'statut_cloud':
          if (!connected) return 'deconnecte'
          if (args.synchronisation) return devices.length ? 'pret' : 'facteur_requis'
          return 'connecte_persistant'
        case 'connecter_cloud':
          if (current !== args.motDePasseCloud) throw 'Identifiants incorrects.'
          if (devices.length) {
            phase = 'login'
            return { totp_connexion: devices }
          }
          connected = true
          return 'connecte_persistant'
        case 'demander_recuperation_cloud':
          expires = Date.now() + 3_600_000
          phase = 'email'
          return 'code_recuperation'
        case 'verifier_recuperation_cloud':
          if (phase !== 'email' || args.code !== '000042' || Date.now() >= expires) throw 'Code incorrect, expiré ou déjà utilisé.'
          phase = 'recovery'
          return devices.length ? { totp_recuperation: devices } : 'sans_facteur'
        case 'verifier_totp_cloud':
          if (args.code !== '004242' || args.facteur !== devices.at(-1)?.id) throw 'Code d’application incorrect ou expiré.'
          if (phase === 'login') {
            connected = true
            return 'connecte_persistant'
          }
          if (phase !== 'recovery') throw 'Étape expirée.'
          phase = 'password'
          return 'nouveau_mot_de_passe'
        case 'reinitialiser_mot_de_passe_cloud':
          if (phase !== 'password' || connected) throw 'Vérification requise.'
          current = args.motDePasseCloud
          phase = null
          return revoked ? 'mot_de_passe_modifie' : 'revocation_incertaine'
        case 'lister_appareils_cloud': return { appareils: [...devices] }
        case 'associer_appareil_cloud':
          if (args.motDePasseCloud !== current || (devices.length && (args.code !== '004242' || args.facteur !== devices[0].id))) throw 'Vérification refusée.'
          pending = args.nom
          return { association: btoa('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="30" height="30"/></svg>') }
        case 'afficher_uri_cloud': return { uri: 'otpauth://totp/fictif?secret=TEST' }
        case 'activer_appareil_cloud':
          if (!pending || args.code !== '123456') throw 'Code d’application incorrect ou expiré.'
          devices.push({ name: pending, id: pending })
          pending = null
          return 'connecte_persistant'
        case 'retirer_appareil_cloud':
          if (args.motDePasseCloud !== current || args.facteur === args.appareil || args.code !== '004242') throw 'Vérification refusée.'
          devices = devices.filter(d => d.id !== args.appareil)
          return 'connecte_persistant'
        case 'annuler_verification_cloud':
          pending = phase = null
          return connected ? 'connecte_persistant' : 'deconnecte'
        case 'unlock':
          if (args.password !== 'maitre-local') throw 'Mot de passe maître incorrect.'
          return { ouverture: 'test' }
        case 'charger': return { Perso: [] }
        default: return undefined
      }
    }
    window.__TAURI__ = { core: { invoke: window.demoVault(invoke) }, updater: { check: async () => null } }
  }, { dark, count, revoked })
  await page.goto('/')
  await clicks(page, 'Compte Cloud')
}

async function requestCode(page) {
  await clicks(page, 'Mot de passe Cloud oublié ?')
  await page.getByLabel('Adresse e-mail').fill(email)
  await clicks(page, 'Demander un code')
  await expect(page.getByText(/Si un compte correspond/)).toBeVisible()
}

async function verify(page, value) {
  await code(page).fill(value)
  await clicks(page, 'Vérifier le code')
}

async function login(page, value) {
  await page.getByLabel('Adresse e-mail').fill(email)
  await page.getByLabel('Mot de passe Cloud', { exact: true }).fill(value)
  await clicks(page, 'Se connecter')
}

for (const dark of [true, false]) {
  test(`récupération avec l’appareil de secours, reconnexion et coffre hors ligne en thème ${dark ? 'sombre' : 'clair'}`, async ({ page }) => {
    test.slow() // Parcours complet, avec reconnexion et déverrouillage local.
    await open(page, { dark, revoked: dark })
    await requestCode(page)
    await expect(button(page, 'Renvoyer le code')).toBeDisabled()
    await verify(page, '0000042')
    await expect(page.getByRole('alert')).toContainText('6 chiffres')
    await verify(page, '123456')
    await expect(page.getByRole('alert')).toContainText('incorrect')
    await expect(code(page)).toHaveValue('')
    await verify(page, '000 042')
    await page.getByLabel('Secours').check()
    await verify(page, '111111')
    await expect(page.getByRole('alert')).toContainText('incorrect')
    await expect(page.getByLabel('Nouveau mot de passe Cloud')).toHaveCount(0)
    await verify(page, '004242')
    const next = page.getByLabel('Nouveau mot de passe Cloud')
    const repeat = page.getByLabel('Confirmer le mot de passe Cloud')
    for (const [value, failure] of [['court', '12 caractères'], ['界'.repeat(25), '72 octets'], [password, 'correspondent']]) {
      await next.fill(value)
      await repeat.fill('différent')
      await clicks(page, 'Modifier le mot de passe Cloud')
      await expect(page.getByRole('alert')).toContainText(failure)
    }
    await repeat.fill(password)
    await clicks(page, 'Modifier le mot de passe Cloud')
    await expect(page.getByText(dark ? /Mot de passe Cloud modifié. Reconnectez/ : /déconnexion de tous les appareils n’a pas pu/)).toBeVisible()
    await login(page, 'ancien')
    await expect(page.getByRole('alert')).toContainText('incorrect')
    await login(page, password)
    await expect(page.getByText('Compte Cloud connecté')).toHaveCount(0)
    await page.getByLabel('Secours').check()
    await verify(page, '004242')
    await expect(page.locator('#master-password')).toBeVisible()
    await expect(page.getByText(/synchronis/i)).toHaveCount(0)
    await expect(page.locator('#master-password')).toHaveValue('')
    const calls = await page.evaluate(() => window.calls)
    expect(calls.filter(c => c === 'reinitialiser_mot_de_passe_cloud')).toHaveLength(1)
    expect(calls.some(c => ['unlock', 'charger', 'recuperer_coffre', 'memoriser_session_cloud'].includes(c))).toBe(false)
    const storage = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))
    for (const value of ['000042', '004242', password]) expect(storage).not.toContain(value)
    await page.evaluate(() => { window.offline = true })
    await page.locator('#master-password').fill(password)
    await clicks(page, 'Déverrouiller')
    await expect(page.getByRole('alert')).toHaveText('Mot de passe incorrect.')
    await page.locator('#master-password').fill('maitre-local')
    await clicks(page, 'Déverrouiller')
    await expect(page.getByTestId('vault-workspace')).toBeVisible()
  })
}

test('expiration au bout d’une heure et refus sans appareil', async ({ page }) => {
  await page.clock.install()
  await open(page, { count: 0 })
  await requestCode(page)
  await page.clock.fastForward(61_000)
  await expect(button(page, 'Renvoyer le code')).toBeEnabled()
  await page.clock.fastForward(3_600_000)
  await verify(page, '000042')
  await expect(page.getByRole('alert')).toContainText('expiré')
  await clicks(page, 'Renvoyer le code')
  await verify(page, '000042')
  await expect(page.getByText('Récupération impossible')).toBeVisible()
  await expect(page.getByLabel('Nouveau mot de passe Cloud')).toHaveCount(0)
  await clicks(page, 'Retour à la connexion')
  await expect(page.getByLabel('Mot de passe Cloud')).toBeVisible()
})

test('abandon du défi sans accès à un appareil', async ({ page }) => {
  await open(page)
  await requestCode(page)
  await verify(page, '000042')
  await page.getByText('Appareil perdu ?').click()
  await expect(page.getByText(/peut rester inaccessible/)).toBeVisible()
  await clicks(page, 'Retour au coffre local')
  await expect(page.locator('#master-password')).toHaveValue('')
  expect(await page.evaluate(() => window.calls)).toContain('annuler_verification_cloud')
  await clicks(page, 'Compte Cloud')
  await clicks(page, 'Mot de passe Cloud oublié ?')
  await page.getByLabel('Adresse e-mail').fill(email)
  await expect(page.getByRole('button', { name: /Demander un code/ })).toBeDisabled()
})

for (const dark of [true, false]) {
  test(`migration volontaire, association et retrait en thème ${dark ? 'sombre' : 'clair'}`, async ({ page }) => {
    test.slow() // Deux associations, les essais de codes incorrects et le retrait.
    await page.setViewportSize({ width: 900, height: 640 })
    await open(page, { count: 0, dark })
    await login(page, 'ancien')
    await expect(page.getByText(/requise pour récupérer/)).toBeVisible()
    await clicks(page, 'Sécurité du compte')
    for (const name of ['Principal', 'Secours']) {
      await clicks(page, name === 'Principal' ? 'Associer un appareil' : 'Associer un second appareil')
      await page.getByLabel('Nom de l’appareil').fill(name)
      await page.getByLabel('Mot de passe Cloud actuel').fill('ancien')
      if (name === 'Secours') await code(page).fill('004242')
      await clicks(page, 'Obtenir le code QR')
      const qr = page.getByRole('img', { name: 'Code QR d’association' })
      await expect(qr).toBeVisible()
      await expect.poll(() => qr.evaluate(img => img.naturalWidth)).toBeGreaterThan(0)
      await expect(page.getByLabel('Adresse secrète')).toHaveCount(0)
      await clicks(page, 'Afficher l’adresse otpauth://')
      await expect(page.getByLabel('Adresse secrète')).toHaveValue(/^otpauth:/)
      await code(page).fill('111111')
      await clicks(page, 'Activer l’appareil')
      await expect(page.getByRole('alert')).toContainText('incorrect')
      await expect(page.getByLabel('Adresse secrète')).toHaveCount(0)
      await code(page).fill('123456')
      await clicks(page, 'Activer l’appareil')
      await expect(page.getByText(name, { exact: true })).toBeVisible()
      await expect(qr).toHaveCount(0)
    }
    await clicks(page, 'Retirer Principal')
    await expect(page.getByRole('radio', { name: 'Secours' })).toBeChecked()
    await expect(page.getByRole('radio', { name: 'Principal' })).toHaveCount(0)
    await page.getByLabel('Mot de passe Cloud actuel').fill('ancien')
    await code(page).fill('004242')
    await clicks(page, 'Confirmer le retrait')
    await expect(page.getByText('Appareil retiré.')).toBeVisible()
    await expect(page.getByText('Secours', { exact: true })).toBeVisible()
    await expect(button(page, 'Retirer Secours')).toHaveCount(0)
    expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain('otpauth')
  })
}
