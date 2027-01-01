import { demoVault } from '../../src/dev/demoVault.js'
import { test, expect } from '@playwright/test'

const PASSWORD = 'Nouveau-Secret-1'

async function start(page, { configured = false, biometry = true, refusals = 0, needsKit = false } = {}) {
  await page.addInitScript({ content: `window.demoVault = ${demoVault.toString()}` })
  await page.addInitScript(({ configured, biometry, refusals, needsKit, password }) => {
    window.calls = []
    // Un rechargement de la page vaut un redémarrage de Clave : le coffre existe déjà.
    configured ||= sessionStorage.getItem('coffre') === 'true'
    let enrolled = false
    let unlocked = false
    const listeners = {}
    window.systemLock = () => { unlocked = false; listeners['system-locked']?.({}) }
    const auth = () => ({ configured, unlocked, recovery_configured: configured })
    const invoke = async (command, args) => {
      window.calls.push({ command, args })
      switch (command) {
        case 'auth_status': return auth()
        case 'biometrie_status': return { isAvailable: biometry, isEnabled: enrolled, biometryType: biometry ? 'WindowsHello' : 'None', error: null, needsKit }
        case 'setup_master_password':
          configured = unlocked = true
          sessionStorage.setItem('coffre', 'true')
          return { ...auth(), ouverture: 'creation', recoveryKey: 'kit-fictif' }
        case 'activer_biometrie':
          if (refusals-- > 0) throw 'Authentification annulée.'
          if (args.password !== password || (args.cleRecuperation || '') !== (needsKit ? 'kit-fictif' : '')) throw 'Secrets inattendus.'
          enrolled = true
          unlocked = false
          return true
        case 'unlock':
          if (args.password !== password) throw 'Mot de passe incorrect.'
          unlocked = true
          return { ...auth(), ouverture: 'reouverture' }
        case 'charger': return { Perso: [] }
        case 'autofill_status':
        case 'set_autofill_enabled':
        case 'set_desktop_autofill_enabled':
          if (!unlocked) throw 'Coffre fermé.'
          return { enabled: true, running: true, desktopEnabled: true, desktopSupported: true, desktopPlatform: 'windows', extensionConnected: Boolean(window.extensionConnected) }
        case 'definir_verrouillage_systeme':
        case 'definir_protection_ecran':
          if (!unlocked) throw 'Coffre fermé.'
          return { supported: true }
        case 'statut_cloud': return args?.synchronisation ? 'non_configure' : 'deconnecte'
        case 'ouvrir_portail_cloud':
          if (unlocked) throw 'Le coffre aurait dû se fermer.'
          window.portalOpened = true
          return
        case 'verrouillage_systeme_status': return { supported: true, onSessionLock: true, onSleep: true }
        case 'protection_ecran_status': return { supported: true, enabled: false }
        case 'preparer_extension':
          if (window.folderError) throw window.folderError
          return 'Clave - Extension navigateur'
        case 'lock': unlocked = false; return auth()
        default: return undefined
      }
    }
    window.__TAURI__ = {
      core: { invoke: window.demoVault(invoke) },
      updater: { check: async () => null },
      event: { listen: async (name, handler) => {
        listeners[name] = handler
        return () => { if (listeners[name] === handler) delete listeners[name] }
      } },
    }
  }, { configured, biometry, refusals, needsKit, password: PASSWORD })
  await page.goto('/')
}

const next = page => page.locator('#welcome-next').click()
const title = (page, name) => page.getByRole('heading', { name, exact: true })
const callsTo = (page, pattern) => page.evaluate(source => window.calls.filter(c => new RegExp(source).test(c.command)), pattern)
const settings = '^(set_|definir_)'

async function createVault(page) {
  await expect(title(page, 'Créer votre coffre')).toBeVisible()
  await page.locator('#master-password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Créer le coffre' }).click()
  await expect(title(page, 'Gardez votre kit de secours')).toBeVisible()
  // Le coffre ne doit pas être visible avant la fin de la configuration.
  await expect(page.getByTestId('vault-workspace')).toHaveCount(0)
  await expect(page.locator('#confirm-recovery-kit')).toBeDisabled()
  await page.locator('#recovery-kit-saved').check()
  await page.locator('#confirm-recovery-kit').click()
}

async function openAbout(page) {
  await page.getByRole('button', { name: 'Paramètres', exact: true }).click()
  await page.getByRole('button', { name: 'À propos', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Rechercher une mise à jour' })).toBeVisible()
}

// Animations actives : la fermeture du kit ne doit pas empêcher l’étape suivante d’apparaître.
test('active la biométrie juste après le mot de passe maître, sans nouvelle saisie', async ({ page }) => {
  await start(page)
  await expect(title(page, 'Bienvenue dans Clave')).toBeVisible()
  await next(page)
  await createVault(page)
  await expect(title(page, 'Comment ouvrir votre coffre ?')).toBeVisible()
  await expect(page.getByRole('progressbar')).toHaveAttribute('aria-valuetext', 'Étape 3 sur 7')
  await expect(page.getByRole('radio', { name: 'Windows Hello' })).toBeChecked()
  await page.getByRole('button', { name: 'Activer et continuer' }).click()
  await expect(title(page, 'Où remplir vos identifiants ?')).toBeVisible()
  expect((await callsTo(page, '^(activer_biometrie|unlock)$')).map(c => c.command)).toEqual(['activer_biometrie', 'unlock'])
  await expect(page.getByRole('button', { name: 'Retour', exact: true })).toHaveCount(0)
})

test('applique les choix à la fin, coffre ouvert', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await start(page)
  await next(page)
  await createVault(page)
  await next(page)
  await expect(page.getByRole('checkbox', { name: 'Sites web' })).not.toBeChecked()
  await page.getByRole('checkbox', { name: 'Applications de bureau' }).check()
  await next(page)
  await page.getByRole('checkbox', { name: 'Cacher Clave sur les captures d’écran' }).uncheck()
  await page.getByRole('button', { name: 'Retour', exact: true }).click()
  await expect(page.getByRole('checkbox', { name: 'Applications de bureau' })).toBeChecked()
  await next(page)
  await next(page)
  await page.getByRole('radio', { name: 'Clair' }).check()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  await next(page)
  await expect(page.getByRole('radio', { name: 'Sur cet ordinateur' })).toBeChecked()
  expect(await callsTo(page, settings)).toEqual([])
  await page.getByRole('button', { name: 'Terminer' }).click()

  await expect(title(page, 'Tout est en place')).toBeVisible()
  const row = name => page.getByRole('listitem').filter({ hasText: name })
  await expect(row('Windows Hello')).toContainText('Activé')
  await expect(row('Applications de bureau')).toContainText('Activé')
  await expect(row('Protection des captures')).toHaveCount(0)
  expect(await callsTo(page, settings)).toEqual([
    { command: 'set_desktop_autofill_enabled', args: { enabled: true } },
    { command: 'set_autofill_enabled', args: { enabled: false } },
    { command: 'definir_verrouillage_systeme', args: { onSessionLock: true, onSleep: true } },
    { command: 'definir_protection_ecran', args: { enabled: false } },
  ])
  await page.getByRole('button', { name: 'Ouvrir mon coffre' }).click()
  await expect(page.getByTestId('vault-workspace')).toBeVisible()
  await openAbout(page)
  await expect(page.locator('#setup-pending')).toHaveCount(0)
})

test('une activation annulée peut être réessayée ou refusée', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await start(page, { refusals: 2 })
  await next(page)
  await createVault(page)
  await next(page)
  await expect(page.getByRole('alert')).toHaveText('Authentification annulée.')
  await next(page)
  await expect.poll(async () => (await callsTo(page, '^activer_biometrie$')).length).toBe(2)
  await expect(page.getByRole('button', { name: 'Activer et continuer' })).toBeEnabled()
  await page.getByRole('radio', { name: 'Mot de passe maître uniquement' }).check()
  await next(page)
  await expect(title(page, 'Où remplir vos identifiants ?')).toBeVisible()
  expect(await callsTo(page, '^unlock$')).toEqual([])
})

test('un verrouillage oublie les secrets et reprend le parcours ensuite', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await start(page)
  await next(page)
  await createVault(page)
  await expect(title(page, 'Comment ouvrir votre coffre ?')).toBeVisible()
  await page.evaluate(() => window.systemLock())
  await expect(title(page, 'Déverrouiller Clave')).toBeVisible()
  await page.locator('#master-password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Déverrouiller', exact: true }).click()
  await expect(title(page, 'Comment ouvrir votre coffre ?')).toBeVisible()
  await next(page)
  expect(await callsTo(page, '^activer_biometrie$')).toEqual([])
  await page.locator('#welcome-master').fill(PASSWORD)
  await expect(page.locator('#welcome-kit')).toHaveCount(0)
  await next(page)
  await expect(title(page, 'Où remplir vos identifiants ?')).toBeVisible()
})

test('la configuration remise à plus tard se reprend depuis À propos, même après un redémarrage', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 920, height: 620 })
  await start(page)
  await next(page)
  await createVault(page)
  await page.getByRole('button', { name: 'Configurer plus tard' }).click()
  await expect(page.getByTestId('vault-workspace')).toBeVisible()
  expect(await callsTo(page, settings)).toEqual([])
  await page.reload()
  await page.locator('#master-password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Déverrouiller', exact: true }).click()
  await openAbout(page)
  await page.getByRole('button', { name: 'Continuer la configuration' }).click()
  await expect(title(page, 'Comment ouvrir votre coffre ?')).toBeVisible()
  await expect(page.locator('#welcome-kit')).toHaveCount(0)
  await expect(page.locator('#welcome-next')).toBeInViewport({ ratio: 1 })
  expect(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight)).toBe(true)
  await page.getByRole('radio', { name: 'Mot de passe maître uniquement' }).check()
  await next(page)
  // Les réglages affichés sont ceux en place : tout était déjà autorisé dans ce pont.
  await expect(page.getByRole('checkbox', { name: 'Sites web' })).toBeChecked()
  await page.getByRole('checkbox', { name: 'Sites web' }).uncheck()
  await next(page)
  await expect(page.getByRole('checkbox', { name: 'Cacher Clave sur les captures d’écran' })).not.toBeChecked()
  for (let step = 0; step < 3; step++) await next(page)
  await page.getByRole('button', { name: 'Ouvrir mon coffre' }).click()
  expect((await callsTo(page, settings)).map(call => call.command)).not.toContain('definir_protection_ecran')
  await openAbout(page)
  await expect(page.locator('#setup-pending')).toHaveCount(0)
})

test('le guide de l’extension mène du dossier au code de liaison', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await start(page, { biometry: false })
  await page.getByRole('button', { name: 'Configurer plus tard' }).click()
  await createVault(page)
  await page.getByRole('button', { name: 'Paramètres', exact: true }).click()
  await page.getByRole('button', { name: 'Remplissage', exact: true }).click()
  const guide = page.locator('#extension-guide')
  await expect(guide.getByRole('listitem')).toHaveCount(7)
  await page.evaluate(() => { window.folderError = 'Impossible de créer le dossier.' })
  await guide.getByRole('button', { name: 'Créer le dossier' }).click()
  await expect(page.getByText('Impossible de créer le dossier.')).toBeVisible()
  await expect(guide.getByRole('status')).toHaveCount(0)
  await page.evaluate(() => { window.folderError = '' })
  await guide.getByRole('button', { name: 'Créer le dossier' }).click()
  await expect(guide.getByRole('status')).toHaveText('Dossier prêt : Documents › Clave - Extension navigateur')
  await expect(guide).toContainText('chrome://extensions')
  await guide.getByRole('radio', { name: 'Edge' }).click()
  await expect(guide).toContainText('edge://extensions')
})

test('un coffre d’un ancien format demande encore la clé du kit', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 920, height: 620 })
  await start(page, { needsKit: true })
  await page.getByRole('button', { name: 'Configurer plus tard' }).click()
  await createVault(page)
  await openAbout(page)
  await page.getByRole('button', { name: 'Continuer la configuration' }).click()
  await page.locator('#welcome-master').fill(PASSWORD)
  await page.locator('#welcome-kit').fill('kit-fictif')
  expect(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight)).toBe(true)
  await next(page)
  await expect(title(page, 'Où remplir vos identifiants ?')).toBeVisible()
})

test('l’extension s’installe pendant le parcours, jusqu’à la liaison confirmée', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 920, height: 620 })
  await start(page, { biometry: false })
  await next(page)
  await createVault(page)
  await page.getByRole('checkbox', { name: 'Sites web' }).check()
  await next(page)
  const fits = () => page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight)
  await expect(title(page, 'Préparez le dossier de l’extension')).toBeVisible()
  await expect(page.getByRole('progressbar')).toHaveAttribute('aria-valuetext', 'Étape 4 sur 7')
  expect(await callsTo(page, '^set_autofill_enabled$')).toHaveLength(1)
  await expect(page.locator('#welcome-next')).toBeDisabled()
  await page.getByRole('radio', { name: 'Edge' }).click()
  await page.evaluate(() => { window.folderError = 'Impossible de créer le dossier.' })
  await page.locator('#prepare-extension').click()
  await expect(page.getByRole('alert')).toHaveText('Impossible de créer le dossier.')
  await page.evaluate(() => { window.folderError = '' })
  await page.locator('#prepare-extension').click()
  await next(page)
  await expect(page.getByText('edge://extensions')).toBeVisible()
  await next(page)
  await expect(title(page, 'Activez le mode développeur')).toBeVisible()
  await next(page)
  await expect(title(page, 'Ajoutez le dossier')).toBeVisible()
  expect(await fits()).toBe(true)
  await next(page)
  await page.getByRole('button', { name: 'Copier le code' }).click()
  expect(await callsTo(page, '^copier_code_liaison$')).toHaveLength(1)
  await expect(page.locator('#welcome-next')).toBeDisabled()
  expect(await fits()).toBe(true)
  await page.evaluate(() => { window.extensionConnected = true })
  await expect(page.getByText('Extension connectée')).toBeVisible()
  for (let step = 0; step < 4; step++) await next(page)
  await expect(title(page, 'Tout est en place')).toBeVisible()
  await expect(page.getByRole('listitem').filter({ hasText: 'Sites web' })).toContainText('Activé')
  await expect(page.getByRole('button', { name: 'Installer : Sites web' })).toHaveCount(0)
})

test('sans biométrie, l’étape n’est pas proposée', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await start(page, { biometry: false })
  await next(page)
  await createVault(page)
  await expect(title(page, 'Où remplir vos identifiants ?')).toBeVisible()
  await expect(page.getByRole('progressbar')).toHaveAttribute('aria-valuetext', 'Étape 3 sur 6')
})

test('le compte Clave se connecte coffre fermé, puis le mot de passe maître termine', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await start(page)
  await next(page)
  await createVault(page)
  await next(page)
  await page.getByRole('checkbox', { name: 'Sites web' }).check()
  await next(page)
  await page.getByRole('button', { name: 'Installer plus tard' }).click()
  for (let step = 0; step < 2; step++) await next(page)
  await page.getByRole('radio', { name: 'Avec un compte Clave' }).check()
  await next(page)
  await expect.poll(() => page.evaluate(() => window.portalOpened)).toBe(true)
  await expect(title(page, 'Se connecter')).toHaveCount(0)
  await expect(page.locator('#master-password')).toBeVisible()
  await expect(page.getByTestId('biometric-scanner')).toHaveCount(0)
  await page.locator('#master-password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Déverrouiller', exact: true }).click()
  await page.getByRole('button', { name: 'Installer : Sites web' }).click()
  await expect(title(page, 'Installer l’extension')).toBeInViewport()
  await page.locator('#close-settings').click()
  await expect(page.getByTestId('vault-workspace')).toBeVisible()
})

test('passer les étapes ne modifie aucun réglage', async ({ page }) => {
  await start(page)
  await page.getByRole('button', { name: 'Configurer plus tard' }).click()
  await createVault(page)
  await expect(page.getByTestId('vault-workspace')).toBeVisible()
  await expect(page.locator('#welcome-next')).toHaveCount(0)
  expect(await callsTo(page, `${settings}|activer_biometrie`)).toEqual([])
})

test('un coffre existant ne voit pas les premiers pas', async ({ page }) => {
  await start(page, { configured: true })
  await expect(title(page, 'Déverrouiller Clave')).toBeVisible()
  await expect(page.locator('#welcome-next')).toHaveCount(0)
})

test('les premiers pas tiennent dans la fenêtre minimale', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 920, height: 620 })
  await start(page)
  const fits = async () => {
    await expect(page.locator('#welcome-next')).toBeInViewport({ ratio: 1 })
    expect(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight)).toBe(true)
  }
  await fits()
  await next(page)
  await expect(title(page, 'Créer votre coffre')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight)).toBe(true)
  await page.locator('#master-password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Créer le coffre' }).click()
  await expect(page.locator('#confirm-recovery-kit')).toBeInViewport({ ratio: 1 })
  expect(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight)).toBe(true)
  await page.locator('#recovery-kit-saved').check()
  await page.locator('#confirm-recovery-kit').click()
  for (let step = 0; step < 5; step++) {
    await expect(page.getByText(`Étape ${step + (step > 1 ? 4 : 3)} sur ${step > 1 ? 8 : 7}`)).toBeVisible()
    await fits()
    if (step === 1) for (const box of await page.getByRole('checkbox').all()) await box.check()
    await next(page)
    if (step === 1) await page.getByRole('button', { name: 'Installer plus tard' }).click()
  }
  await expect(page.getByRole('button', { name: 'Ouvrir mon coffre' })).toBeInViewport({ ratio: 1 })
  expect(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight)).toBe(true)
})
