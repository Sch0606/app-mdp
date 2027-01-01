import { test, expect } from '@playwright/test'
import { demoVault } from '../../src/dev/demoVault.js'

import { desktop, installPortal, openPortal } from './portal.js'
test.use({ contextOptions: { reducedMotion: 'reduce' } })
test.afterEach(async ({ context }) => context.unrouteAll({ behavior: 'wait' }))

// WebView simulée. Aucun envoi de courriel, appel Supabase ou calcul TOTP.
const email = 'fictif@example.invalid'
const password = 'nouveau-fictif-2026'
const button = (page, name) => page.getByRole('button', { name, exact: true })
const clicks = (page, name) => button(page, name).click()
const code = page => page.locator('#cloud-verification-code')

async function open(page, { dark = true, count = 2, revoked = true, primary = 'Principal' } = {}) {
  await installPortal(page)
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort())
  await page.addInitScript({ content: `window.demoVault = ${demoVault.toString()}` })
  await page.addInitScript(({ dark, count, revoked, primary }) => {
    localStorage.setItem('clave-dark-mode', String(dark))
    let devices = [primary, 'Secours'].slice(0, count).map(name => ({ name, id: name }))
    let pending, expires, phase, connected = false, current = 'ancien'
    window.calls = []
    window.expireCode = () => { expires = Date.now() }
    const invoke = async (command, args) => {
      window.calls.push(command)
      if (window.offline && command.endsWith('_cloud')) throw 'Compte inaccessible.'
      switch (command) {
        case 'ouvrir_portail_cloud': return window.launchPortal(args)
        case 'auth_status': return { configured: true, unlocked: false, recovery_configured: true }
        case 'lock': return { configured: true, unlocked: false, recovery_configured: true }
        case 'statut_cloud':
          if (!connected) return 'deconnecte'
          if (args.synchronisation) return devices.length ? 'pret' : 'facteur_requis'
          return 'connecte_persistant'
        case 'creer_compte_cloud':
          current = args.motDePasseCloud
          phase = 'signup'
          return 'confirmation'
        case 'confirmer_email_cloud':
          if (phase !== 'signup' || args.code !== '000042') throw 'Code incorrect.'
          phase = null
          connected = true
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
        case 'modifier_adresse_cloud':
          pending = args.email
          phase = 'current'
          return 'code_adresse_actuelle'
        case 'confirmer_adresse_cloud':
          if (Object.keys(args).join() !== 'code' || !pending) throw 'Demande non valide.'
          if (phase === 'current' && args.code === '000042') {
            phase = 'next'
            return 'code_nouvelle_adresse'
          }
          if (phase !== 'next' || args.code !== '000043') throw 'Code incorrect.'
          window.accountEmail = pending
          pending = phase = null
          return { adresse_modifiee: { email: window.accountEmail } }
        case 'modifier_mot_de_passe_cloud':
          if (current !== args.motDePasseCloud) throw 'Mot de passe incorrect.'
          if (devices.length && (args.code !== '004242' || args.facteur !== devices.at(-1)?.id)) throw 'Code incorrect.'
          current = args.nouveauMotDePasse
          return 'connecte_persistant'
        case 'desactiver_validation_cloud':
          if (devices.length !== 1 || devices[0].id !== args.facteur || args.code !== '004242' || current !== args.motDePasseCloud) throw 'Vérification refusée.'
          devices = []
          return 'connecte_persistant'
        case 'associer_appareil_cloud':
          if (args.motDePasseCloud !== current || devices.length || Object.keys(args).length !== 1) throw 'Vérification refusée.'
          pending = 'Application d’authentification'
          return { association: btoa('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="30" height="30"/></svg>') }
        case 'afficher_uri_cloud': return { uri: 'otpauth://totp/fictif?issuer=Clave&secret=jbswy3dpehpk3pxp&period=30' }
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
    window.cloudApi = invoke
    window.__TAURI__ = { core: { invoke: window.demoVault(invoke) }, updater: { check: async () => null } }
  }, { dark, count, revoked, primary })
  await page.goto('/')
  await page.locator('#master-password').fill('maitre-local')
  await clicks(page, 'Déverrouiller')
  return openPortal(page)
}

async function requestCode(page) {
  await clicks(page, 'Mot de passe Cloud oublié ?')
  await page.getByLabel('Adresse e-mail').fill(email)
  await clicks(page, 'Demander un code')
  await expect(page.getByText(/Si un compte correspond/)).toBeVisible()
}

async function verify(page, value) {
  await code(page).fill(value)
}

async function login(page, value) {
  await page.getByLabel('Adresse e-mail').fill(email)
  await page.getByLabel('Mot de passe Cloud', { exact: true }).fill(value)
  await clicks(page, 'Se connecter')
}

for (const dark of [true, false]) {
  test(`une ancienne association Clave reste utilisable et peut être retirée en thème ${dark ? 'sombre' : 'clair'}`, async ({ page }) => {
    page = await open(page, { count: 1, dark, primary: 'Clave' })
    await login(page, 'ancien')
    await expect(page.getByText(/où votre coffre est déjà accessible/)).toBeVisible()
    await verify(page, '004242')
    await clicks(page, 'Sécurité du compte')
    await expect(page.getByText(/Pour changer d’application/)).toBeVisible()
    await clicks(page, 'Désactiver')
    await page.getByLabel('Mot de passe Cloud actuel').fill('ancien')
    await verify(page, '004242')
    await clicks(page, 'Confirmer la désactivation')
    await expect(page.getByText('Désactivée', { exact: true })).toBeVisible()
    await expect(page.getByText(/Pour changer d’application/)).toHaveCount(0)
  })

  test(`récupération avec l’appareil de secours, reconnexion et coffre hors ligne en thème ${dark ? 'sombre' : 'clair'}`, async ({ page }) => {
    test.slow() // Parcours complet, avec reconnexion et déverrouillage local.
    page = await open(page, { dark, revoked: dark })
    await requestCode(page)
    await expect(button(page, 'Renvoyer le code')).toBeDisabled()
    await expect(button(page, 'Vérifier le code')).toHaveCount(0)
    await code(page).fill('0000042')
    await code(page).press('Enter')
    await expect(page.getByRole('alert')).toContainText('6 chiffres')
    expect(await desktop(page).evaluate(() => window.calls)).not.toContain('verifier_recuperation_cloud')
    await verify(page, '123456')
    await expect(page.getByRole('alert')).toContainText('incorrect')
    await expect(code(page)).toHaveValue('')
    await expect(code(page)).toBeFocused()
    await expect(page.locator('.cloud-code-cell')).toHaveText(['', '', '', '', '', ''])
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
    await expect(page.getByText('Compte Cloud connecté')).toBeVisible()
    await clicks(page, 'Revenir à Clave')
    await expect(page.getByText('Vous pouvez fermer cet onglet.')).toBeVisible()
    page = desktop(page)
    await clicks(page, 'Verrouiller')
    await expect(page.locator('#master-password')).toBeVisible()
    await expect(page.getByText(/synchronis/i)).toHaveCount(0)
    await expect(page.locator('#master-password')).toHaveValue('')
    const calls = await desktop(page).evaluate(() => window.calls)
    expect(calls.filter(c => c === 'reinitialiser_mot_de_passe_cloud')).toHaveLength(1)
    expect(calls.slice(calls.indexOf('ouvrir_portail_cloud')).some(c => ['unlock', 'charger', 'recuperer_coffre', 'memoriser_session_cloud'].includes(c))).toBe(false)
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
  page = await open(page, { count: 0 })
  await requestCode(page)
  await page.clock.fastForward(61_000)
  await expect(button(page, 'Renvoyer le code')).toBeEnabled()
  await desktop(page).evaluate(() => window.expireCode())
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
  page = await open(page)
  await requestCode(page)
  await verify(page, '000042')
  await page.getByText('Appareil perdu ?').click()
  await expect(page.getByText(/peut rester inaccessible/)).toBeVisible()
  await clicks(page, 'Retour à la connexion')
  expect(await desktop(page).evaluate(() => window.calls)).toContain('annuler_verification_cloud')
  await clicks(page, 'Mot de passe Cloud oublié ?')
  await page.getByLabel('Adresse e-mail').fill(email)
  await expect(page.getByRole('button', { name: /Demander un code/ })).toBeDisabled()
  await clicks(page, 'Revenir à Clave')
  await expect(page.getByText('Vous pouvez fermer cet onglet.')).toBeVisible()
  await clicks(desktop(page), 'Verrouiller')
  await expect(desktop(page).locator('#master-password')).toHaveValue('')
})

test('la confirmation de l’adresse propose une association explicite et mène directement au QR et à la clé', async ({ page }) => {
  page = await open(page, { count: 0 })
  await page.setViewportSize({ width: 375, height: 812 })
  await page.getByRole('tab', { name: 'Inscription' }).click()
  await page.getByLabel('Adresse e-mail').fill(email)
  await page.getByLabel('Mot de passe Cloud').fill(password)
  await clicks(page, 'Créer le compte')
  const confirmation = page.getByLabel('Code de confirmation à 6 chiffres')
  await expect(button(page, 'Confirmer le code')).toHaveCount(0)
  await confirmation.fill('999999')
  await expect(page.getByRole('alert')).toContainText('incorrect')
  await expect(confirmation).toBeFocused()
  await expect(button(page, 'Configurer maintenant')).toHaveCount(0)
  await confirmation.fill('000042')
  await expect(button(page, 'Configurer maintenant')).toBeVisible()
  await expect(button(page, 'Plus tard')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await clicks(page, 'Configurer maintenant')
  const field = page.getByLabel('Mot de passe Cloud actuel')
  await expect(field).toHaveValue('')
  expect(await desktop(page).evaluate(() => window.calls)).not.toContain('associer_appareil_cloud')
  await field.fill(password)
  await clicks(page, 'Obtenir le code QR et la clé')
  await expect(page.getByRole('img', { name: 'Code QR d’association' })).toBeVisible()
  await expect(button(page, 'Copier la clé')).toBeVisible()
  await code(page).fill('123456')
  await clicks(page, 'Activer l’application')
  await expect(page.getByText('Connectée', { exact: true })).toBeVisible()
  await clicks(page, 'Vue d’ensemble')
  await expect(button(page, 'Configurer maintenant')).toHaveCount(0)
})

for (const dark of [true, false]) {
  test(`l’application unique apparaît connectée après vérification en thème ${dark ? 'sombre' : 'clair'}`, async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 640 })
    page = await open(page, { count: 0, dark })
    await login(page, 'ancien')
    await expect(page.getByText(/requise pour récupérer/)).toBeVisible()
    await clicks(page, 'Sécurité du compte')
    await expect(page.getByText('Désactivée', { exact: true })).toBeVisible()
    await clicks(page, 'Activer')
    const name = 'Application d’authentification'
    await expect(page.getByRole('combobox')).toHaveCount(0)
    await expect(page.getByLabel('Nom de l’application')).toHaveCount(0)
    await expect(button(page, 'Ajouter à Clave et activer')).toHaveCount(0)
    await expect(button(page, 'Obtenir le code QR et la clé')).toBeEnabled()
    await page.getByLabel('Mot de passe Cloud actuel').fill('ancien')
    await page.evaluate(blocked => {
      window.copies = []
      Object.defineProperty(navigator, 'clipboard', { value: {
        async writeText(value) {
          if (blocked) throw new DOMException('Refus', 'NotAllowedError')
          window.copies.push(value)
        },
      } })
    }, !dark)
    await clicks(page, 'Obtenir le code QR et la clé')
    const qr = page.getByRole('img', { name: 'Code QR d’association' })
    await expect(qr).toBeVisible()
    await expect.poll(() => qr.evaluate(img => img.naturalWidth)).toBeGreaterThan(0)
    await expect(page.getByLabel('Adresse secrète')).toHaveCount(0)
    const key = page.getByRole('textbox', { name: 'Clé de configuration' })
    await expect(key).toHaveCount(0)
    expect(await desktop(page).evaluate(() => window.calls)).not.toContain('afficher_uri_cloud')
    expect(await page.evaluate(() => window.copies)).toEqual([])
    await clicks(page, 'Copier la clé')
    if (dark) {
      await expect(button(page, 'Clé copiée')).toBeVisible()
      expect(await page.evaluate(() => window.copies)).toEqual(['JBSWY3DPEHPK3PXP'])
      await expect(key).toHaveCount(0)
      await clicks(page, 'Afficher la clé')
    } else {
      await expect(page.getByText(/Copie bloquée/)).toBeVisible()
      await expect(key).toBeFocused()
      expect(await key.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd))).toBe('JBSWY3DPEHPK3PXP')
    }
    await expect(key).toHaveValue('JBSWY3DPEHPK3PXP')
    await clicks(page, 'Masquer la clé')
    await expect(key).toHaveCount(0)
    if (dark) {
      await expect(page.getByText(/application d’authentification externe/)).toBeVisible()
      await clicks(page, 'Afficher la clé')
      await expect(key).toBeVisible()
      await page.evaluate(() => window.dispatchEvent(new Event('blur')))
      await expect(key).toHaveCount(0)
    }
    await clicks(page, 'Afficher la clé')
    await expect(key).toBeVisible()
    await clicks(page, 'Afficher l’adresse otpauth://')
    await expect(key).toHaveCount(0)
    await expect(page.getByLabel('Adresse secrète')).toHaveValue(/^otpauth:/)
    await code(page).fill('111111')
    await clicks(page, 'Activer l’application')
    await expect(page.getByRole('alert')).toContainText('incorrect')
    await expect(page.getByLabel('Adresse secrète')).toHaveCount(0)
    await expect(page.getByText('Connectée', { exact: true })).toHaveCount(0)
    await code(page).fill('123456')
    await clicks(page, 'Activer l’application')
    await expect(page.getByText(name, { exact: true })).toBeVisible()
    await expect(qr).toHaveCount(0)
    await clicks(page, 'Vue d’ensemble')
    await clicks(page, 'Sécurité du compte')
    await expect(page.getByRole('status')).toContainText(name)
    await expect(page.getByRole('status')).toContainText('Connectée')
    await expect(page.getByText('Activée', { exact: true })).toBeVisible()
    await expect(button(page, 'Désactiver')).toBeVisible()
    await expect(page.getByRole('button', { name: /Ajouter|Retirer/ })).toHaveCount(0)
    expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toMatch(/otpauth|JBSWY3DPEHPK3PXP/i)
  })

  test(`un ancien compte peut garder une seule application en thème ${dark ? 'sombre' : 'clair'}`, async ({ page }) => {
    page = await open(page, { count: 2, dark })
    await login(page, 'ancien')
    await page.getByLabel('Secours').check()
    await verify(page, '004242')
    await clicks(page, 'Sécurité du compte')
    await expect(page.getByRole('button', { name: /Ajouter/ })).toHaveCount(0)
    await expect(button(page, 'Désactiver')).toBeDisabled()
    await clicks(page, 'Retirer Principal')
    await expect(page.getByRole('radio')).toHaveCount(0)
    await expect(code(page)).toHaveAccessibleName(/Secours/)
    await page.getByLabel('Mot de passe Cloud actuel').fill('ancien')
    await code(page).fill('004242')
    await clicks(page, 'Confirmer le retrait')
    await expect(page.getByText('Application retirée.')).toBeVisible()
    await expect(page.getByText('Secours', { exact: true })).toBeVisible()
    await expect(button(page, 'Retirer Secours')).toHaveCount(0)
    await expect(button(page, 'Désactiver')).toBeEnabled()
    await expect(page.getByRole('button', { name: /Ajouter/ })).toHaveCount(0)
  })
}

test('avec une seule application, la connexion demande directement son code', async ({ page }) => {
  page = await open(page, { count: 1 })
  await login(page, 'ancien')
  await expect(code(page)).toHaveAccessibleName('Code de vérification')
  await expect(page.getByText('Principal', { exact: true })).toHaveCount(0)
  await expect(button(page, 'Vérifier le code')).toHaveCount(0)
  await expect(page.getByRole('img', { name: 'Clave', exact: true })).toHaveCount(0)
  await expect(page.getByRole('radio')).toHaveCount(0)
  await verify(page, '004242')
  await expect(page.getByRole('heading', { name: 'Compte Cloud connecté' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Voir les ordinateurs autorisés' })).toBeEnabled()
})

test('la correction annule l’envoi automatique et Entrée ne double pas la vérification', async ({ page }) => {
  const now = Date.now()
  await page.clock.install({ time: now })
  const web = await open(page, { count: 1 })
  await login(web, 'ancien')
  const field = code(web)
  await expect(field).toBeFocused()
  await web.clock.pauseAt(now + 60_000)
  const attempts = () => page.evaluate(() => window.calls.filter(c => c === 'verifier_totp_cloud').length)
  await field.fill('004241')
  await field.press('Backspace')
  await web.clock.runFor(500)
  expect(await attempts()).toBe(0)
  await field.press('1')
  await field.press('Enter')
  await expect(web.getByRole('alert')).toContainText('incorrect')
  await web.clock.runFor(500)
  expect(await attempts()).toBe(1)
  await expect(field).toHaveValue('')
  await field.fill('004 242')
  await web.clock.runFor(500)
  await expect(web.getByRole('heading', { name: 'Compte Cloud connecté' })).toBeVisible()
  expect(await attempts()).toBe(2)
})

for (const dark of [true, false]) {
  test(`les six cases suivent le curseur et la sélection en thème ${dark ? 'sombre' : 'clair'}`, async ({ page }) => {
    const web = await open(page, { count: 1, dark })
    await web.setViewportSize({ width: dark ? 320 : 900, height: 740 })
    await login(web, 'ancien')
    const field = code(web)
    const cells = web.locator('.cloud-code-cell')
    await expect(field).toBeFocused()
    await expect(field).toHaveAttribute('autocomplete', 'one-time-code')
    await expect(cells).toHaveCount(6)
    await expect(web.locator('label[for="cloud-verification-code"]')).toHaveCSS('justify-content', 'center')
    const boxes = await cells.evaluateAll(items => items.map(item => item.getBoundingClientRect().toJSON()))
    const gaps = boxes.slice(1).map((box, i) => box.left - boxes[i].right)
    expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThan(1)
    expect(boxes.every(box => box.top === boxes[0].top && Math.abs(box.width - box.height) < 1)).toBe(true)
    expect(boxes[5].right).toBeLessThanOrEqual(web.viewportSize().width)
    await field.pressSequentially('015')
    await expect(cells).toHaveText(['0', '1', '5', '', '', ''])
    await expect(cells.nth(3).locator('.cloud-code-caret')).toBeVisible()
    await field.press('Backspace')
    await expect(cells.nth(2).locator('.cloud-code-caret')).toBeVisible()
    await web.mouse.click(boxes[1].x + boxes[1].width / 2, boxes[1].y + 10)
    await field.pressSequentially('0424')
    await expect(field).toHaveValue('00424')
    await expect(cells.nth(5).locator('.cloud-code-caret')).toBeVisible()
    await field.press('2')
    await expect(web.getByRole('heading', { name: 'Compte Cloud connecté' })).toBeVisible()
    expect(await page.evaluate(() => window.calls.filter(c => c === 'verifier_totp_cloud'))).toHaveLength(1)
  })
}

async function security(page, count = 1, dark = true) {
  const web = await open(page, { count, dark })
  await login(web, 'ancien')
  if (count) await verify(web, '004242')
  await clicks(web, 'Sécurité du compte')
  return web
}

test('le changement d’adresse vérifie les deux codes dans l’ordre et actualise le compte', async ({ page }) => {
  const web = await security(page)
  await web.setViewportSize({ width: 360, height: 740 })
  const section = web.getByRole('region', { name: 'Adresse e-mail du compte' })
  const sidebar = web.locator('aside dd')
  await expect(section).toContainText('compte@example.invalid')
  await clicks(section, 'Modifier')
  const address = web.getByLabel('Nouvelle adresse e-mail')
  await address.fill('COMPTE@example.invalid')
  await clicks(web, 'Envoyer les codes')
  await expect(web.getByRole('alert')).toContainText('différente')
  const next = 'une.adresse.plus.longue.pour.le.test@example.invalid'
  await address.fill(next)
  await clicks(web, 'Envoyer les codes')
  await expect(web.getByRole('heading', { name: 'Confirmer l’adresse actuelle' })).toBeVisible()
  await expect(button(web, 'Confirmer le code')).toHaveCount(0)
  await code(web).fill('000043')
  await expect(web.getByRole('alert')).toContainText('incorrect')
  await expect(code(web)).toHaveValue('')
  await code(web).fill('000042')
  await expect(web.getByRole('heading', { name: 'Confirmer la nouvelle adresse' })).toBeVisible()
  await expect(button(web, 'Confirmer le code')).toHaveCount(0)
  await expect(code(web)).toHaveValue('')
  await expect(sidebar).toHaveText('compte@example.invalid')
  await code(web).fill('000 043')
  await expect(sidebar).toHaveText(next)
  expect(await page.evaluate(() => window.calls.filter(c => c === 'confirmer_adresse_cloud'))).toHaveLength(3)
  await expect(section).toContainText(next)
  await clicks(web, 'Vue d’ensemble')
  await clicks(web, 'Sécurité du compte')
  await expect(section).toContainText(next)
  expect(await web.evaluate(() => document.documentElement.scrollWidth)).toBe(360)
})

test('annuler le changement d’adresse conserve l’adresse actuelle et permet de gérer la sécurité', async ({ page }) => {
  const web = await security(page, 0, false)
  const section = web.getByRole('region', { name: 'Adresse e-mail du compte' })
  await clicks(section, 'Modifier')
  await web.getByLabel('Nouvelle adresse e-mail').fill('autre@example.invalid')
  await clicks(web, 'Envoyer les codes')
  await expect(code(web)).toBeVisible()
  await clicks(web, 'Annuler')
  await expect(section).toContainText('compte@example.invalid')
  await expect(button(web, 'Activer')).toBeEnabled()
  expect(await page.evaluate(() => window.calls)).toContain('annuler_verification_cloud')
})

for (const count of [0, 1]) {
  test(`le mot de passe Cloud se modifie depuis Sécurité avec ${count} application`, async ({ page }) => {
    const web = await security(page, count, Boolean(count))
    await clicks(web.getByRole('region', { name: 'Mot de passe', exact: true }), 'Modifier')
    await web.getByLabel('Mot de passe Cloud actuel', { exact: true }).fill('ancien')
    await web.getByLabel('Nouveau mot de passe Cloud', { exact: true }).fill(password)
    if (count) await code(web).fill('004242')
    else await expect(code(web)).toHaveCount(0)
    const confirm = web.getByLabel('Confirmer le nouveau mot de passe', { exact: true })
    await confirm.fill('différent')
    await clicks(web, 'Enregistrer le mot de passe')
    await expect(web.getByRole('alert')).toContainText('ne correspondent pas')
    expect(await page.evaluate(() => window.calls)).not.toContain('modifier_mot_de_passe_cloud')
    await confirm.fill(password)
    await clicks(web, 'Enregistrer le mot de passe')
    await expect(web.getByText('Mot de passe Cloud modifié.')).toBeVisible()
    await expect(web.locator('input[type="password"]')).toHaveCount(0)
    expect(await web.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(password)
    expect(await page.evaluate(() => window.calls)).not.toContain('reinitialiser_mot_de_passe_cloud')
  })
}

test('la désactivation exige une confirmation et un code valide avant de changer le statut', async ({ page }) => {
  const web = await security(page, 1, false)
  await expect(web.getByText('Activée', { exact: true })).toBeVisible()
  await clicks(web, 'Désactiver')
  await expect(web.getByText(/synchronisation utilisera un code par e-mail/)).toBeVisible()
  await clicks(web, 'Annuler')
  await expect(web.getByText('Activée', { exact: true })).toBeVisible()
  await clicks(web, 'Désactiver')
  const current = web.getByLabel('Mot de passe Cloud actuel')
  await current.fill('ancien')
  await code(web).fill('123456')
  await clicks(web, 'Confirmer la désactivation')
  await expect(web.getByRole('alert')).toContainText('refusée')
  await expect(current).toHaveValue('')
  await current.fill('ancien')
  await code(web).fill('004242')
  await clicks(web, 'Confirmer la désactivation')
  await expect(web.getByText('Désactivée', { exact: true })).toBeVisible()
  await expect(button(web, 'Activer')).toBeEnabled()
  await expect(button(web, 'Désactiver')).toHaveCount(0)
  await clicks(web, 'Vue d’ensemble')
  await expect(web.getByText(/requise pour récupérer/)).toBeVisible()
})
