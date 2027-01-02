import { readdir, readFile } from 'node:fs/promises'
import { test, expect } from '@playwright/test'
import { demoVault } from '../../src/dev/demoVault.js'
import { sessionResponse } from '../../src/portail/sessionWorker.js'

import { desktop, installPortal, openPortal } from './portal.js'

// Évite le rendu WebGL continu du fond pendant les parcours du compte sur le runner Windows.
test.use({ contextOptions: { reducedMotion: 'reduce' } })
test.afterEach(async ({ context }) => context.unrouteAll({ behavior: 'wait' }))

async function start(page, { dark = true, configured = true, offline = false, enabled = true, initial = 'deconnecte', available = true, expectedPassword = 'compte-fictif', weak = false } = {}) {
  await installPortal(page)
  // Aucun accès externe, même si une requête directe est ajoutée dans l’interface.
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1'
    ? route.continue() : route.abort())
  await page.addInitScript({ content: `window.demoVault = ${demoVault.toString()}` })
  await page.addInitScript(({ dark, configured, offline, enabled, initial, available, expectedPassword, weak }) => {
    localStorage.setItem('clave-dark-mode', String(dark))
    let cloud = enabled ? initial : 'non_configure'
    const connected = available ? 'connecte_persistant' : 'connecte_temporaire'
    // Horloge et politique de test locales. Le quota réel reste côté Supabase.
    const accounts = new Map()
    const limited = 'Trop de tentatives. Patientez avant de réessayer.'
    let attempts = []
    let issued = 0
    window.offline = offline
    window.mailUnavailable = false
    window.expireCloudSession = () => {
      cloud = 'expire'
      window.emitCloud('compte-cloud', cloud)
    }
    window.calls = []
    window.operations = []
    window.outcomes = []
    const invoke = async (command, args) => {
      window.calls.push({ command, fields: Object.keys(args), leaked: JSON.stringify(args).includes('maitre-local') })
      if (window.offline && ['creer_compte_cloud', 'renvoyer_code_cloud', 'confirmer_email_cloud', 'connecter_cloud'].includes(command)) {
        throw 'Compte inaccessible.'
      }
      const account = accounts.get(args.email)
      switch (command) {
        case 'ouvrir_portail_cloud':
          if (window.portalError) throw window.portalError
          return window.launchPortal(args)
        case 'auth_status': return { configured, unlocked: false, recovery_configured: true }
        case 'actualiser_photo_cloud': {
          if (window.offline) throw 'Compte inaccessible.'
          if (window.photoBusy) {
            window.photoBusy = false
            throw 'Compte occupé. Réessayez dans un instant.'
          }
          if (window.delayPhoto) await new Promise(resolve => { window.releasePhoto = resolve })
          const photo = window.syncPhoto ? await window.syncPhoto(args) : args.photo
          window.profilePhoto = { reference: args.reference, photo }
          return { profil: { photo } }
        }
        case 'supprimer_compte_cloud':
          if (args.motDePasseCloud !== expectedPassword) throw 'Mot de passe Cloud incorrect.'
          cloud = 'deconnecte'
          window.emitCloud('compte-cloud', cloud)
          return cloud
        case 'profil_local_cloud':
          return cloud.startsWith('connecte')
            ? { profil_local: { email: window.accountEmail || 'compte@example.invalid', reference: window.profileId || 'test' } }
            : cloud
        case 'statut_cloud':
          if (args.synchronisation && window.checkBusy) {
            window.checkBusy = false
            throw 'Compte occupé. Réessayez dans un instant.'
          }
          return args.synchronisation && cloud.startsWith('connecte')
            ? window.syncStatus || 'facteur_requis' : cloud
        case 'gerer_ordinateurs_cloud': {
          window.operations.push(args.operation)
          if (args.operation === 'code_email') return 'code_envoye'
          if (window.accountReply) return window.accountReply
          const proof = args.operation.valider_association
          if (proof?.demande === 'email' && proof.code !== '000042') throw 'Code e-mail incorrect.'
          if (proof && proof.demande !== 'session-email' && proof.code !== '000042') {
            throw 'Code d’application incorrect ou expiré.'
          }
          return { coffre: structuredClone(window.outcomes.shift()) }
        }
        case 'creer_compte_cloud':
        case 'renvoyer_code_cloud': {
          if (account?.confirmed || (!account && command === 'renvoyer_code_cloud')) return 'confirmation'
          if (account && Date.now() < account.nextSend) throw limited
          if (window.mailUnavailable) throw 'Compte inaccessible. Vérifiez votre connexion ou réessayez plus tard.'
          if (command === 'creer_compte_cloud' && args.motDePasseCloud !== expectedPassword) throw 'Identifiants incorrects.'
          const code = ['000042', '123456', '000000'][issued++]
          if (!code) throw 'Émission inattendue dans la simulation.'
          const save = command === 'creer_compte_cloud' ? args.enregistrer : account?.save
          accounts.set(args.email, { code, expiresAt: Date.now() + 3_600_000, nextSend: Date.now() + 60_000, save })
          return 'confirmation'
        }
        case 'confirmer_email_cloud': {
          attempts = attempts.filter(time => Date.now() - time < 300_000)
          if (attempts.length >= 30) throw limited
          attempts.push(Date.now())
          if (!account?.code || args.code !== account.code || Date.now() >= account.expiresAt) {
            throw 'Code incorrect, expiré ou déjà utilisé.'
          }
          accounts.set(args.email, { confirmed: true })
          cloud = connected
          if (account.save) return { inscription: { session: cloud, acces: configured ? 'enregistre' : 'en_attente' } }
          return cloud
        }
        case 'connecter_cloud':
          if (args.motDePasseCloud !== expectedPassword) throw 'Identifiants incorrects.'
          if (account && !account.confirmed) return 'confirmation'
          cloud = weak ? 'connecte_a_renforcer' : connected
          return cloud
        case 'deconnecter_cloud':
          if (window.delayLogout) await new Promise(resolve => { window.finishLogout = resolve })
          cloud = window.logoutStatus || 'deconnecte'
          window.profilePhoto = null
          return cloud
        case 'unlock': return { ouverture: 'test' }
        case 'setup_master_password': return { ouverture: 'test', recoveryKey: 'kit-fictif' }
        case 'charger': return window.categories || { Perso: [] }
        case 'charger_corbeille': return window.trash || []
        case 'charger_historique': return window.historyRows || []
        case 'lock': return { configured, unlocked: false }
        default: return undefined
      }
    }
    const listeners = new Map()
    window.emitCloud = (name, payload) => listeners.get(name)?.({ payload })
    window.listensToCloud = name => listeners.has(name)
    window.cloudApi = invoke
    window.ageCode = (age) => { accounts.get('compte@example.invalid').expiresAt = Date.now() + 3_600_000 - age }
    window.__TAURI__ = { core: { invoke: window.demoVault(invoke) }, updater: { check: async () => null },
      event: { listen: async (name, handler) => {
        listeners.set(name, handler)
        return () => { if (listeners.get(name) === handler) listeners.delete(name) }
      } } }
  }, { dark, configured, offline, enabled, initial, available, expectedPassword, weak })
  await page.goto('/')
  if (!configured) await page.getByRole('button', { name: 'Configurer plus tard' }).click()
  await expect(page.locator('#master-password')).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.calls.some(c => c.command === 'statut_cloud'))).toBe(true)
  expect(await page.evaluate(() => window.calls.some(({ command }) => command.endsWith('_cloud') && command !== 'statut_cloud'))).toBe(false)
}

const syncChecks = page => page.evaluate(() => window.calls.filter(c => c.command === 'statut_cloud' && c.fields.includes('synchronisation')).length)
const button = (page, name) => page.getByRole('button', { name, exact: true })
const pairing = page => page.getByRole('dialog', { name: 'Synchronisation', exact: true })

const approval = {
  etat: 'association', actif: false, admin: false, disponible: true,
  liaison: { phase: 'validation', demande: 'demande-fictive', appareils: [{ id: 'principal', name: 'Principal' }] },
}
const complete = { actif: true, etat: 'termine', disponible: true }
async function connectToVault(page, dark, outcomes) {
  await start(page, { dark })
  await page.evaluate(replies => {
    window.syncStatus = 'pret'
    window.outcomes = replies
    window.categories = { Perso: [{ plateforme: 'Accès local', email: 'local@example.invalid', mdp: 'valeur fictive' }] }
  }, outcomes)
  await expect(page.locator('#master-password')).toBeVisible()
  await expect(page.getByText(/synchronis/i)).toHaveCount(0)
  await expect(button(page, 'Ouvrir et synchroniser')).toHaveCount(0)
  await unlock(page)
  const web = await openPortal(page)
  await button(page, 'Retour au coffre').click()
  expect(await page.evaluate(() => window.operations)).toEqual([])
  await fill(web)
  await button(web, 'Se connecter').click()
  await expect(web.getByRole('heading', { name: 'Compte Cloud connecté' })).toBeVisible()
}

async function unlock(page) {
  await page.locator('#master-password').fill('maitre-local')
  await button(page, 'Déverrouiller').click()
  await expect(page.getByTestId('vault-workspace')).toBeVisible()
}

test('le profil reste centré au-dessus du coffre et préserve le brouillon', async ({ page }) => {
  await start(page)
  await unlock(page)
  await page.locator('#new-access').click()
  const field = page.locator('#plateforme')
  await field.fill('Saisie en cours')
  const trigger = page.locator('#cloud-account')
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'Mon profil' })
  await expect(dialog).toBeVisible()
  await expect(page.getByTestId('vault-workspace')).toBeVisible()
  await expect(field).toHaveValue('Saisie en cours')
  const panel = await dialog.locator('.profile-panel').boundingBox()
  const viewport = page.viewportSize()
  expect(panel.width).toBeLessThan(viewport.width * 0.6)
  expect(panel.height).toBeLessThan(viewport.height * 0.6)
  expect(Math.abs(panel.x * 2 + panel.width - viewport.width)).toBeLessThan(2)
  expect(Math.abs(panel.y * 2 + panel.height - viewport.height)).toBeLessThan(2)
  const nav = dialog.getByRole('tablist')
  await expect(nav).toHaveAttribute('aria-orientation', 'vertical')
  const profile = nav.getByRole('tab', { name: 'Profil' })
  const account = nav.getByRole('tab', { name: 'Compte' })
  await expect(profile).toBeFocused()
  const sidebar = await nav.boundingBox()
  expect(sidebar.x + sidebar.width).toBeLessThan((await dialog.getByRole('tabpanel').boundingBox()).x)
  expect((await account.boundingBox()).y).toBeGreaterThan((await profile.boundingBox()).y)
  await page.keyboard.press('ArrowDown')
  await expect(account).toBeFocused()
  await expect(account).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Control+k')
  await expect(page.locator('dialog[open]')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(trigger).toBeFocused()
  await expect(field).toHaveValue('Saisie en cours')
  await trigger.click()
  await expect(profile).toHaveAttribute('aria-selected', 'true')
  await page.mouse.click(12, 12)
  await expect(dialog).toHaveCount(0)
  await expect(field).toHaveValue('Saisie en cours')
  expect(await callsTo(page, 'ouvrir_portail_cloud')).toBe(0)
})

for (const dark of [true, false]) test(`le portail reprend la miniature en thème ${dark ? 'sombre' : 'clair'}`, async ({ page }) => {
  await start(page, { dark, initial: 'connecte_persistant' })
  await unlock(page)
  await page.locator('#cloud-account').click()
  await page.locator('input[type=file]').setInputFiles('src-tauri/icons/icon.png')
  const photo = page.getByRole('img', { name: 'Photo de profil' })
  await expect(photo).toBeVisible()
  const src = await photo.getAttribute('src')
  await page.keyboard.press('Escape')
  const web = await openPortal(page)
  const avatar = web.locator('.portal-identity img')
  await expect(avatar).toHaveAttribute('src', src)
  await expect.poll(() => avatar.evaluate(img => img.naturalWidth)).toBeGreaterThan(0)
  await page.bringToFront()
  await page.getByRole('tab', { name: 'Profil', exact: true }).click()
  await button(page, 'Retirer la photo').click()
  await expect(photo).toHaveCount(0)
  await web.bringToFront()
  await web.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(avatar).toHaveCount(0)
  await expect(web.locator('.portal-identity .account-avatar')).toHaveText('C')
})

test('la reconnexion restaure la photo du bon compte sans revenir sur l’onglet', async ({ page }) => {
  await start(page, { initial: 'connecte_persistant' })
  await unlock(page)
  await page.locator('#cloud-account').click()
  await page.locator('input[type=file]').setInputFiles('src-tauri/icons/icon.png')
  const photo = page.getByRole('img', { name: 'Photo de profil' })
  await expect(photo).toBeVisible()
  const src = await photo.getAttribute('src')
  await page.keyboard.press('Escape')
  const web = await openPortal(page)
  const avatar = web.locator('.portal-identity img')
  await expect(avatar).toHaveAttribute('src', src)
  await button(web, 'Se déconnecter sur cet appareil').click()
  await expect(web.getByLabel('Adresse e-mail')).toBeVisible()
  await page.evaluate(() => {
    window.photoBusy = true
    window.delayPhoto = true
  })
  await fill(web)
  await button(web, 'Se connecter').click()
  await expect(web.getByRole('definition')).toHaveText('compte@example.invalid')
  await expect(avatar).toHaveCount(0)
  await page.waitForFunction(() => window.releasePhoto !== undefined)
  await page.evaluate(() => {
    window.delayPhoto = false
    window.releasePhoto()
  })
  await expect(avatar).toHaveAttribute('src', src)
  await expect.poll(() => avatar.evaluate(img => img.naturalWidth)).toBeGreaterThan(0)

  await button(web, 'Se déconnecter sur cet appareil').click()
  await expect(web.getByLabel('Adresse e-mail')).toBeVisible()
  await page.evaluate(() => {
    window.profileId = 'autre'
    window.accountEmail = 'autre@example.invalid'
  })
  await fill(web, 'autre@example.invalid')
  await button(web, 'Se connecter').click()
  await expect(web.getByRole('definition')).toHaveText('autre@example.invalid')
  await expect.poll(() => page.evaluate(() => window.profilePhoto)).toEqual({ reference: 'autre', photo: '' })
  await expect(avatar).toHaveCount(0)
  await expect(web.locator('.portal-identity .account-avatar')).toHaveText('A')
})

test('deux PC retrouvent la photo du compte dans Clave et le portail sans rétablir une photo retirée', async ({ page, browser }) => {
  test.slow()
  const photos = new Map()
  function syncPhoto({ reference, photo, restaurer }) {
    if (!restaurer || (!photos.has(reference) && photo)) photos.set(reference, photo)
    return photos.get(reference) ?? ''
  }
  await page.exposeFunction('syncPhoto', syncPhoto)
  await start(page, { initial: 'connecte_persistant' })
  await unlock(page)
  await page.locator('#cloud-account').click()
  await page.locator('input[type=file]').setInputFiles('src-tauri/icons/icon.png')
  const image = page.getByRole('img', { name: 'Photo de profil' })
  await expect(image).toBeVisible()
  const original = await image.getAttribute('src')
  expect(photos.get('test')).toBe(original)
  const other = await browser.newContext({ baseURL: page.url(), reducedMotion: 'reduce' })
  try {
    const pc = await other.newPage()
    await pc.exposeFunction('syncPhoto', syncPhoto)
    await start(pc, { dark: false })
    await unlock(pc)
    await expect(pc.locator('#cloud-account img')).toHaveCount(0)
    const web = await openPortal(pc)
    await fill(web)
    await button(web, 'Se connecter').click()
    await expect(web.locator('.portal-identity img')).toHaveAttribute('src', original)
    await expect(pc.locator('#cloud-account img')).toHaveAttribute('src', original)
    await pc.getByRole('tab', { name: 'Profil', exact: true }).click()
    await expect(pc.getByText(/Votre photo suit votre compte/)).toBeVisible()
    await pc.locator('input[type=file]').setInputFiles('src-tauri/icons/tray-template.png')
    const replacement = pc.getByRole('img', { name: 'Photo de profil' })
    await expect(replacement).not.toHaveAttribute('src', original)
    const updated = await replacement.getAttribute('src')
    await page.reload()
    await unlock(page)
    await expect(page.locator('#cloud-account img')).toHaveAttribute('src', updated)
    await page.locator('#cloud-account').click()
    await button(page, 'Retirer la photo').click()
    await expect(image).toHaveCount(0)
    await button(web, 'Se déconnecter sur cet appareil').click()
    await fill(web)
    await button(web, 'Se connecter').click()
    await expect(web.getByRole('definition')).toHaveText('compte@example.invalid')
    await expect.poll(() => pc.evaluate(() => window.profilePhoto?.photo)).toBe('')
    await expect(web.locator('.portal-identity img')).toHaveCount(0)
    await expect(pc.locator('#cloud-account img')).toHaveCount(0)
    expect(photos.get('test')).toBe('')
  } finally {
    await other.unrouteAll({ behavior: 'wait' })
    await other.close()
  }
})

test('hors ligne, une modification refusée préserve la photo du compte', async ({ page }) => {
  await start(page, { initial: 'connecte_persistant' })
  await unlock(page)
  await page.locator('#cloud-account').click()
  await page.locator('input[type=file]').setInputFiles('src-tauri/icons/icon.png')
  const image = page.getByRole('img', { name: 'Photo de profil' })
  await expect(image).toBeVisible()
  const src = await image.getAttribute('src')
  await page.evaluate(() => { window.offline = true })
  await button(page, 'Retirer la photo').click()
  await expect(page.getByRole('alert')).toContainText('Vérifiez votre connexion')
  await expect(image).toHaveAttribute('src', src)
  expect(await page.evaluate(() => localStorage.getItem('clave-profile-photo-test'))).toBe(src)
})

test('le profil local conserve la photo après redémarrage sans ouvrir le portail', async ({ page }) => {
  await start(page)
  await unlock(page)
  await page.locator('#cloud-account').click()
  await expect(page.getByRole('dialog', { name: 'Mon profil' }).getByRole('tab')).toHaveCount(2)
  await expect(page.getByRole('tab', { name: 'Profil' })).toHaveAttribute('aria-selected', 'true')
  const picker = page.locator('input[type=file]')
  const chooser = page.waitForEvent('filechooser')
  await button(page, 'Choisir une photo').click()
  await (await chooser).setFiles('src-tauri/icons/icon.png')
  const photo = page.getByRole('img', { name: 'Photo de profil' })
  await expect(photo).toBeVisible()
  const thumbnail = await photo.getAttribute('src')
  expect(thumbnail).toMatch(/^data:image\/(webp|png);base64,/)
  await expect.poll(() => photo.evaluate(img => img.naturalWidth)).toBe(256)
  await picker.setInputFiles({ name: 'document.txt', mimeType: 'text/plain', buffer: Buffer.from('texte') })
  await expect(page.getByRole('alert')).toContainText('JPG, PNG ou WebP')
  await picker.setInputFiles({ name: 'invalide.png', mimeType: 'image/png', buffer: Buffer.from('texte') })
  await expect(page.getByRole('alert')).toContainText('Impossible de lire')
  await expect(photo).toHaveAttribute('src', thumbnail)
  await picker.setInputFiles('src-tauri/icons/tray-template.png')
  await expect(photo).not.toHaveAttribute('src', thumbnail)
  await button(page, 'Retour au coffre').click()
  const avatar = page.locator('#cloud-account img')
  await expect(avatar).toBeVisible()
  const saved = await avatar.getAttribute('src')
  expect(await callsTo(page, 'ouvrir_portail_cloud')).toBe(0)
  await page.reload()
  await unlock(page)
  await expect(avatar).toHaveAttribute('src', saved)
  await page.locator('#cloud-account').click()
  await button(page, 'Retirer la photo').click()
  await expect(photo).toHaveCount(0)
  await page.getByRole('tab', { name: 'Compte' }).click()
  await expect(page.getByText('Aucun compte connecté')).toBeVisible()
  await expect(page.getByText('Cloud inactif', { exact: true })).toBeVisible()
  await page.setViewportSize({ width: 320, height: 600 })
  const portal = button(page, 'Se connecter dans le navigateur')
  await expect(portal).toBeInViewport({ ratio: 1 })
  await page.keyboard.press('Escape')
  await expect(page.locator('#profile-dialog')).toHaveCount(0)
  await expect(page.locator('#cloud-account')).toBeVisible()
  await expect(avatar).toHaveCount(0)
  expect(await callsTo(page, 'ouvrir_portail_cloud')).toBe(0)
  expect(await callsTo(page, 'profil_local_cloud')).toBe(0)
})

test('le profil suit le compte connecté, la pause du Cloud et le verrouillage en thème clair', async ({ page }) => {
  await start(page, { dark: false, initial: 'connecte_persistant' })
  await page.evaluate(() => { window.syncStatus = 'suspendu' })
  await unlock(page)
  await page.locator('#cloud-account').click()
  await page.locator('input[type=file]').setInputFiles('src-tauri/icons/icon.png')
  const photo = page.getByRole('img', { name: 'Photo de profil' })
  await expect(photo).toBeVisible()
  await page.getByRole('tab', { name: 'Compte' }).click()
  await expect(page.getByText('compte@example.invalid')).toBeVisible()
  await expect(page.getByText('Cloud en pause')).toBeVisible()
  await expect(button(page, 'Gérer mon compte').locator('svg')).toBeVisible()
  await page.evaluate(() => {
    window.accountEmail = 'nouvelle@example.invalid'
    window.emitCloud('compte-cloud', 'connecte_persistant')
  })
  await expect(page.getByText('nouvelle@example.invalid')).toBeVisible()
  await page.getByRole('tab', { name: 'Profil' }).click()
  await expect(photo).toBeVisible()
  await page.evaluate(() => {
    window.profileId = 'autre'
    window.accountEmail = 'autre@example.invalid'
    window.emitCloud('compte-cloud', 'connecte_persistant')
  })
  await expect(button(page, 'Choisir une photo')).toBeEnabled()
  await expect(photo).toHaveCount(0)
  await page.getByRole('tab', { name: 'Compte' }).click()
  await expect(page.getByText('autre@example.invalid')).toBeVisible()
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('@example.invalid')
  await button(page, 'Verrouiller').click()
  await expect(page.locator('#master-password')).toBeVisible()
  await expect(page.getByText('autre@example.invalid')).toHaveCount(0)
  expect(await callsTo(page, 'ouvrir_portail_cloud')).toBe(0)
})

test('avant la création du coffre, une panne du navigateur laisse la création disponible', async ({ page }) => {
  await start(page, { configured: false })
  await page.evaluate(() => { window.portalError = 'Navigateur indisponible.' })
  await button(page, 'Compte Cloud').click()
  await expect(page.locator('#toast')).toContainText('Navigateur indisponible.')
  await expect(page.locator('#master-password')).toBeEditable()
})

test('le déverrouillage commence par le titre et réserve la connexion Cloud au profil', async ({ page }) => {
  await start(page)
  await expect(page.getByRole('heading', { name: 'Déverrouiller Clave' })).toBeVisible()
  await expect(page.locator('.auth-panel .auth-brand, .auth-panel img')).toHaveCount(0)
  await expect(button(page, 'Compte Cloud')).toHaveCount(0)
  await page.evaluate(() => { window.portalError = 'Navigateur indisponible.' })
  await unlock(page)
  await page.locator('#cloud-account').click()
  await page.getByRole('tab', { name: 'Compte' }).click()
  expect(await callsTo(page, 'ouvrir_portail_cloud')).toBe(0)
  await button(page, 'Se connecter dans le navigateur').click()
  await expect(page.getByRole('dialog', { name: 'Mon profil' }).getByRole('alert')).toHaveText('Navigateur indisponible.')
  await expect(page.locator('#profile-portal')).toBeEnabled()
  await button(page, 'Retour au coffre').click()
  await expect(page.getByTestId('vault-workspace')).toBeVisible()
  expect(await callsTo(page, 'ouvrir_portail_cloud')).toBe(1)
})

test('le portail masque à nouveau le mot de passe et ne le conserve pas entre les onglets', async ({ page }) => {
  await page.clock.install()
  await start(page)
  await unlock(page)
  const web = await openPortal(page)
  await fill(web)
  const password = web.locator('#cloud-password')
  const show = button(web, 'Afficher le mot de passe')
  await show.click()
  await expect(password).toHaveAttribute('type', 'text')
  await web.clock.fastForward(10_001)
  await expect(password).toHaveAttribute('type', 'password')
  await expect(password).toHaveValue('compte-fictif')
  await show.click()
  await web.evaluate(() => window.dispatchEvent(new Event('blur')))
  await expect(password).toHaveAttribute('type', 'password')
  await show.click()
  await web.getByRole('tab', { name: 'Inscription' }).click()
  await expect(password).toHaveAttribute('type', 'password')
  await expect(password).toHaveValue('')
  await expect(web.getByLabel('Adresse e-mail')).toHaveValue('compte@example.invalid')
  expect(await callsTo(page, 'connecter_cloud')).toBe(0)
})

test('sur écran étroit, le portail guide la correction de l’adresse avant la connexion', async ({ page }) => {
  await start(page, { dark: false })
  await unlock(page)
  const web = await openPortal(page)
  await web.setViewportSize({ width: 320, height: 640 })
  await fill(web, 'adresse-incomplete')
  await button(web, 'Se connecter').click()
  await expect(web.getByLabel('Adresse e-mail')).toBeFocused()
  await expect(web.getByRole('alert')).toContainText('format de votre adresse')
  expect(await callsTo(page, 'connecter_cloud')).toBe(0)
  await button(web, 'Mode sombre').click()
  await expect(button(web, 'Mode clair')).toBeVisible()
  expect(await web.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  await web.getByLabel('Adresse e-mail').fill('compte@example.invalid')
  await expect(web.getByRole('alert')).toHaveCount(0)
  await web.locator('#cloud-password').press('Enter')
  await expect(web.getByRole('heading', { name: 'Compte Cloud connecté' })).toBeVisible()
  expect(await callsTo(page, 'connecter_cloud')).toBe(1)
})

test('un échec de lecture de la session peut être retenté sans recharger le lien', async ({ page }) => {
  await start(page)
  await unlock(page)
  await page.evaluate(() => {
    const invoke = window.cloudApi
    window.cloudApi = (command, args) => {
      if (command === 'statut_cloud') {
        window.cloudApi = invoke
        throw 'Compte occupé.'
      }
      return invoke(command, args)
    }
  })
  const web = await openPortal(page)
  await expect(button(web, 'Réessayer')).toBeVisible()
  await expect(web.locator('input')).toHaveCount(0)
  await button(web, 'Réessayer').click()
  await expect(web.getByLabel('Adresse e-mail')).toBeVisible()
  expect(await callsTo(page, 'ouvrir_portail_cloud')).toBe(1)
})

test('aucune saisie après expiration ou réouverture du lien dans le navigateur', async ({ page }) => {
  await page.clock.install()
  await start(page)
  await unlock(page)
  const web = await openPortal(page)
  await fill(web)
  await web.clock.fastForward(900_001)
  await expect(web.getByRole('heading', { name: 'Ouvrez le portail depuis Clave' })).toBeVisible()
  await expect(web.locator('input')).toHaveCount(0)
  await web.reload()
  await expect(web.locator('input')).toHaveCount(0)
  await expect(web.getByText(/Ce lien a expiré/)).toBeVisible()
  await expect(web.getByText('Mon profil › Compte', { exact: true })).toBeVisible()
  expect(await callsTo(page, 'connecter_cloud')).toBe(0)
})

test('le portail tient dans les fichiers servis par Clave', async () => {
  expect((await readdir('dist/portail')).sort()).toEqual(['_headers', 'clave.svg', 'index.html', 'portail.css', 'portail.js'])
})

test('la vue d’ensemble guide la configuration sans annoncer une protection absente', async ({ page }) => {
  await start(page)
  await unlock(page)
  const web = await openPortal(page)
  await fill(web)
  await button(web, 'Se connecter').click()
  const settings = web.getByRole('region', { name: 'Gestion du compte' })
  const configure = button(web, 'Configurer la vérification en deux étapes')
  await expect(configure).toBeVisible()
  await expect(settings.getByRole('button').first()).toHaveAccessibleName('Configurer la vérification en deux étapes')
  await expect(settings).not.toContainText('Activée')
  await expect(button(web, 'Voir la synchronisation')).toContainText('En attente')
  await configure.click()
  await expect(web.getByRole('heading', { name: 'Sécurité', exact: true })).toBeVisible()
  expect(await callsTo(page, 'deconnecter_cloud')).toBe(0)
})

test('le compte affiche et actualise l’état de ce PC sans recharger le portail', async ({ page }) => {
  await start(page, { initial: 'connecte_persistant', dark: false })
  await unlock(page)
  await page.evaluate(() => { window.syncStatus = 'pret' })
  const web = await openPortal(page)
  await web.setViewportSize({ width: 320, height: 640 })
  const sync = button(web, 'Voir la synchronisation')
  const refresh = button(web, 'Actualiser l’état du compte')
  const heading = web.getByRole('heading', { name: 'Vue d’ensemble', exact: true })
  await expect(heading).toBeFocused()
  await expect(heading).toHaveCSS('outline-style', 'none')
  await expect(sync).toContainText('À associer')
  await expect(sync).toContainText('Ouvrez votre coffre dans Clave')
  await expect(web.getByRole('definition')).toHaveText('compte@example.invalid')
  await expect(button(web, 'Gérer la vérification en deux étapes')).toContainText('Activée')
  await expect(refresh).toBeEnabled()
  await web.keyboard.press('Tab')
  await expect(refresh).toBeFocused()
  await expect(refresh).toHaveCSS('outline-style', 'solid')
  expect(await web.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
  await page.evaluate(() => { window.syncStatus = 'actif' })
  await refresh.click()
  await expect(sync).toContainText('Activée')
  await sync.click()
  await page.evaluate(() => { window.syncStatus = 'suspendu' })
  await refresh.click()
  await expect(web.getByRole('heading', { name: /Cet ordinateur.*En pause/ })).toBeVisible()
  await button(web, 'Vue d’ensemble').click()
  await expect(sync).toContainText('En pause')
  await button(web, 'Voir les ordinateurs autorisés').click()
  await expect(web.getByRole('heading', { name: 'Appareils', exact: true })).toBeFocused()
  await expect(button(web, 'Revenir à Clave')).toBeInViewport()
  const logout = button(web, 'Se déconnecter sur cet appareil')
  const main = await web.getByRole('main').boundingBox()
  expect((await logout.boundingBox()).y).toBeGreaterThanOrEqual(main.y + main.height)
  expect(await callsTo(page, 'ouvrir_portail_cloud')).toBe(1)
  expect(await callsTo(page, 'deconnecter_cloud')).toBe(0)
})

for (const theme of ['dark', 'light']) {
  test('le portail gère les droits et la révocation en thème ' + theme, async ({ page }) => {
    await start(page, { initial: 'connecte_persistant', dark: theme === 'dark' })
    await unlock(page)
    await page.evaluate(() => {
      window.syncStatus = 'actif'
      window.computers = { etat: 'autorise', liste: [
        { nom: 'PC de bureau', principal: true, courant: true, systeme: 'windows', derniere: 1798400000 },
        { nom: 'Portable', principal: false, courant: false, systeme: 'macos', derniere: 1798400000, cible: 'mac' },
      ] }
      const invoke = window.cloudApi
      window.cloudApi = (command, args) => {
        if (command !== 'modifier_ordinateur_cloud') return invoke(command, args)
        if (args.cible !== 'mac') throw 'Poste inconnu.'
        if (args.decision === 'revoquer') window.computers.liste.pop()
        else window.computers.liste[1].principal = args.decision === 'promouvoir'
        return { ordinateurs: { etat: 'modifie', liste: [] } }
      }
    })
    page = await openPortal(page)
    if (theme === 'light') await page.setViewportSize({ width: 390, height: 844 })
    await button(page, 'Appareils').click()
    const rows = page.getByRole('list', { name: 'Ordinateurs autorisés' }).getByRole('listitem')
    await expect(rows).toHaveCount(2)
    await expect(rows.first().getByRole('button')).toHaveCount(0)
    await expect(rows.last()).toContainText('Dernière synchronisation')
    await button(page, 'Nommer administrateur').click()
    await button(page, 'Annuler').click()
    for (const action of ['Nommer administrateur', 'Retirer le rôle administrateur', 'Révoquer l’accès']) {
      await button(page, action).click()
      await expect(button(page, 'Confirmer')).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      await button(page, 'Confirmer').click()
    }
    await expect(rows).toHaveCount(1)
    await expect(page.getByText(/Accès révoqué/)).toBeVisible()
  })
}

for (const [etat, explication] of [
  ['serveur_ancien', 'Le serveur Clave Cloud doit être mis à jour'],
  ['validation_requise', 'Pour gérer vos ordinateurs, activez la validation en deux étapes'],
]) {
  test('Appareils conserve la liste en lecture seule avec le motif ' + etat, async ({ page }) => {
    await start(page, { initial: 'connecte_persistant' })
    await unlock(page)
    await page.evaluate(etat => {
      window.syncStatus = 'actif'
      window.computers = { etat, liste: [
        { nom: 'Bureau', principal: true, courant: true },
        { nom: 'Portable', principal: false, courant: false, cible: 'autre', derniere: 10 },
      ] }
    }, etat)
    const web = await openPortal(page)
    await button(web, 'Appareils').click()
    await expect(web.getByText(explication, { exact: false })).toBeVisible()
    await expect(web.getByRole('list', { name: 'Ordinateurs autorisés' }).getByRole('listitem')).toHaveCount(2)
    await expect(button(web, 'Nommer administrateur')).toHaveCount(0)
    await expect(button(web, 'Révoquer l’accès')).toHaveCount(0)
    if (etat === 'validation_requise') await expect(button(web, 'Ajouter une application')).toBeVisible()
  })
}

test('la page Appareils refuse la gestion aux membres et attend la première synchronisation pour une promotion', async ({ page }) => {
  await start(page, { initial: 'connecte_persistant' })
  await unlock(page)
  await page.evaluate(() => {
    window.syncStatus = 'actif'
    window.computers = { etat: 'autorise', liste: [
      { nom: 'Portable', principal: false, courant: true },
      { nom: 'Poste associé', principal: false, courant: false, cible: 'autre' },
    ] }
  })
  const web = await openPortal(page)
  await button(web, 'Appareils').click()
  await expect(web.getByRole('listitem')).toHaveCount(2)
  await expect(button(web, 'Nommer administrateur')).toHaveCount(0)
  await expect(button(web, 'Révoquer l’accès')).toHaveCount(0)
  await page.evaluate(() => { window.computers.liste[0].principal = true })
  await button(web, 'Actualiser').click()
  await expect(button(web, 'Nommer administrateur')).toBeDisabled()
  await expect(button(web, 'Révoquer l’accès')).toBeEnabled()
})

test('la page Appareils montre les ordinateurs autorisés et permet de réessayer', async ({ page }) => {
  await start(page, { initial: 'connecte_persistant' })
  await unlock(page)
  await page.evaluate(() => { window.computers = { etat: 'hors_ligne', liste: [] } })
  const web = await openPortal(page)
  await button(web, 'Appareils').click()
  // Sans application d’authentification, le registre est inaccessible.
  await button(web, 'Ajouter une application').click()
  await expect(web.getByRole('heading', { name: 'Sécurité', exact: true })).toBeVisible()
  await page.evaluate(() => { window.syncStatus = 'actif' })
  await button(web, 'Appareils').click()
  await expect(web.getByText(/hors ligne/i)).toBeVisible()
  await expect(web.getByRole('listitem')).toHaveCount(0)
  await page.evaluate(() => {
    window.computers = { etat: 'autorise', liste: [
      { nom: 'Premier ordinateur', modele: 'Dell XPS 13 9310', systeme: 'windows', principal: true, courant: true, depuis: 1796000000 },
      { nom: 'Ordinateur associé', modele: 'Apple MacBookPro18,3', systeme: 'macos', principal: false, courant: false, depuis: 1797400000 },
      { nom: 'Ordinateur associé', systeme: null, principal: false, courant: false, depuis: 1797500000 },
    ] }
  })
  await button(web, 'Actualiser').click()
  const list = web.getByRole('list', { name: 'Ordinateurs autorisés' }).getByRole('listitem')
  await expect(list).toHaveCount(3)
  await expect(list.first()).toContainText('Cet ordinateur')
  await expect(list.first()).toContainText('Dell XPS 13 9310')
  await expect(list.first()).toContainText('Windows')
  await expect(list.nth(1)).toContainText('Apple MacBookPro18,3')
  await expect(list.nth(1)).toContainText('macOS')
  await expect(list.last()).toContainText('Modèle indisponible')
  await expect(list.last()).not.toContainText('Windows')
})

test('la barre latérale garde le compte visible à gauche et indique la rubrique ouverte', async ({ page }) => {
  await start(page, { initial: 'connecte_persistant' })
  await unlock(page)
  const web = await openPortal(page)
  await web.setViewportSize({ width: 1280, height: 720 })
  const sidebar = web.getByRole('complementary', { name: 'Mon compte' })
  const nav = sidebar.getByRole('navigation', { name: 'Sections du compte' })
  const email = sidebar.getByRole('definition')
  await expect(email).toHaveText('compte@example.invalid')
  const side = await sidebar.boundingBox()
  const main = await web.getByRole('main').boundingBox()
  expect(side.x + side.width).toBeLessThanOrEqual(main.x)
  const logout = sidebar.getByRole('button', { name: 'Se déconnecter sur cet appareil' })
  await expect(logout).toHaveText('Se déconnecter')
  await expect(logout).toBeInViewport()
  const box = await logout.boundingBox()
  expect(side.y + side.height - box.y - box.height).toBeLessThanOrEqual(32)
  const items = await nav.getByRole('button').evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect().top))
  expect(items).toHaveLength(4)
  expect(items.every((top, index) => !index || top > items[index - 1])).toBe(true)
  for (const [label, heading] of [
    ['Appareils', 'Appareils'],
    ['Sécurité du compte', 'Sécurité'],
    ['Synchronisation', 'Synchronisation'],
    ['Vue d’ensemble', 'Vue d’ensemble'],
  ]) {
    await nav.getByRole('button', { name: label, exact: true }).click()
    await expect(nav.locator('[aria-current="page"]')).toHaveAccessibleName(label)
    await expect(web.getByRole('heading', { name: heading, exact: true })).toBeVisible()
    await expect(email).toBeInViewport()
  }
  await logout.click()
  await expect(sidebar).toHaveCount(0)
  await expect(web.getByText('compte@example.invalid')).toHaveCount(0)
  expect(await callsTo(page, 'deconnecter_cloud')).toBe(1)
})

test('la navigation du compte abandonne une association et garde la session', async ({ page }) => {
  await start(page, { initial: 'connecte_persistant' })
  await unlock(page)
  const web = await openPortal(page)
  const sections = web.getByRole('navigation', { name: 'Sections du compte' })
  await expect(web.getByRole('heading', { name: 'Vue d’ensemble' })).toBeVisible()
  await sections.getByRole('button', { name: 'Sécurité du compte' }).click()
  await expect(web.getByRole('heading', { name: 'Sécurité', exact: true })).toBeVisible()
  await sections.getByRole('button', { name: 'Synchronisation' }).click()
  await expect(web.getByRole('heading', { name: 'Vos ordinateurs' })).toBeVisible()
  await expect.poll(() => callsTo(page, 'annuler_verification_cloud')).toBeGreaterThan(0)
  expect(await callsTo(page, 'deconnecter_cloud')).toBe(0)
  await expect(button(web, 'Se déconnecter sur cet appareil')).toBeEnabled()
})

const site = 'https://portail.clave.fr'

async function servePublicPortal(page, auth = () => Promise.reject(new Error('Appel Auth inattendu'))) {
  const [path, ...lines] = (await readFile('dist/portail/_headers', 'utf8')).trim().split(/\r?\n/)
  expect(path).toBe('/*')
  const headers = Object.fromEntries(lines.map(line => line.trim().split(/: (.*)/, 2)))
  expect(headers['Content-Security-Policy']).toContain("frame-ancestors 'none'")
  expect(headers['Cache-Control']).toBe('no-store')
  await page.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.href === site + '/session') {
      const request = route.request()
      const result = await sessionResponse(new Request(url, {
        method: request.method(), headers: await request.allHeaders(), body: request.postData(),
      }), 'sb_publishable_test_local_uniquement', auth)
      return route.fulfill({ status: result.status, headers: Object.fromEntries(result.headers), body: await result.text() })
    }
    if (url.origin !== site || !['/', '/portail.js', '/portail.css', '/clave.svg'].includes(url.pathname)) {
      return route.abort()
    }
    return route.fulfill({ headers, path: 'dist/portail' + (url.pathname === '/' ? '/index.html' : url.pathname) })
  })
}

test('le portail public affiche les deux formulaires sans contacter le coffre', async ({ page }) => {
  const external = []
  page.on('request', request => {
    if (new URL(request.url()).origin !== site) external.push(request.url())
  })
  await servePublicPortal(page)
  await page.goto(site + '/')
  await expect(page.getByRole('heading', { name: 'Se connecter' })).toBeVisible()
  await expect(page.getByRole('tab', { name: 'Connexion' })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByRole('button', { name: 'Revenir à Clave' })).toHaveCount(0)
  await expect(page.getByText(/Ce lien a expiré/)).toHaveCount(0)
  await page.locator('#cloud-email').fill('web@example.invalid')
  await page.locator('#cloud-password').fill('Exemple temporaire')
  await page.getByRole('tab', { name: 'Inscription' }).click()
  await expect(page.getByRole('heading', { name: 'Créer un compte' })).toBeVisible()
  await expect(page.locator('#cloud-email')).toHaveValue('web@example.invalid')
  await expect(page.locator('#cloud-password')).toHaveValue('')
  await expect(page.getByRole('checkbox', { name: 'Enregistrer cet accès dans Clave' })).toHaveCount(0)
  await expect(page.getByText('Enregistrer cet accès dans Clave', { exact: true })).toBeVisible()
  await expect(page.getByText(/Mon profil › Compte › Se connecter dans le navigateur/)).toBeVisible()
  await page.getByRole('button', { name: 'Mode clair' }).click()
  await expect(page.getByRole('button', { name: 'Mode sombre' })).toBeVisible()
  await page.goto(site + '/?test#ticket=incomplet')
  await expect(page.getByText(/Ce lien a expiré/)).toBeVisible()
  await expect(page.locator('input')).toHaveCount(0)
  await expect(page).toHaveURL(site + '/')
  expect(external).toEqual([])
})

// Comptes synthétiques. Le navigateur ne contacte ni le widget réel ni le projet Supabase.
async function directAccount(page, mfa = false, restore = false) {
  const email = 'web@example.invalid'
  const factor = { id: 'b6f410ce-e106-400c-b49b-1e4142d67388', factor_type: 'totp', status: 'verified' }
  const user = { id: 'ee328ac2-d0e2-4c27-94bb-ef2dd8e74793', email, email_confirmed_at: '2026-01-01', factors: mfa ? [factor] : [] }
  const encode = obj => Buffer.from(JSON.stringify(obj)).toString('base64url')
  const session = aal => ({
    user, expires_in: 3600, token_type: 'bearer', refresh_token: 'session-fictive',
    access_token: [encode({ alg: 'HS256' }), encode({ aal, sub: user.id, exp: Math.floor(Date.now() / 1000) + 3600 }), 'ZmFrZQ'].join('.'),
  })
  const calls = []
  await servePublicPortal(page, async (url, options) => {
    if (url.endsWith('/rest/v1/rpc/clave_profile_photo')) return Response.json({ photo: '' })
    const path = url.split('/auth/v1/')[1]
    calls.push(path)
    if (path === 'token?grant_type=refresh_token') {
      if (JSON.parse(options.body).refresh_token !== 'session-fictive') return new Response(null, { status: 400 })
      return Response.json(session(mfa ? 'aal2' : 'aal1'))
    }
    if (path === 'user') return Response.json(user)
    if (path === 'logout?scope=local') return new Response(null, { status: 204 })
    throw new Error('Opération inattendue')
  })
  await page.route('https://verification.clave.fr/turnstile', route => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    body: `<button onclick="parent.postMessage({type:'clave-turnstile',token:'preuve-fictive'}, '${site}')">Vérifier</button>`,
  }))
  await page.route('https://bpedafhgfqaqunldmoxi.supabase.co/auth/v1/**', route => {
    const request = route.request()
    const url = new URL(request.url())
    const path = url.pathname.slice('/auth/v1/'.length)
    const body = request.postDataJSON()
    calls.push(path + url.search)
    if (['token', 'signup', 'recover', 'resend'].includes(path)) {
      expect(body.gotrue_meta_security?.captcha_token).toBe('preuve-fictive')
    }
    if (path === 'verify') expect(body.token).toBe('000042')
    if (path === 'logout') return route.fulfill({ status: 204 })
    const json = {
      signup: user, token: session('aal1'), verify: session('aal1'), user,
      recover: {}, resend: {},
      ['factors/' + factor.id + '/challenge']: { id: 'challenge' },
      ['factors/' + factor.id + '/verify']: session('aal2'),
    }[path]
    return json ? route.fulfill({ json }) : route.abort()
  })
  await page.goto(site + '/')
  if (!restore) await page.locator('#cloud-email').fill(email)
  return calls
}

const checkRobot = page => page.frameLocator('iframe[title="Vérification Cloudflare Turnstile"]')
  .getByRole('button', { name: 'Vérifier' }).click()

async function installSignupExtension(page, available = true) {
  await page.route(site + '/autofill-core.js', route => route.fulfill({ path: 'browser-extension/autofill-core.js' }))
  await page.evaluate(available => {
    window.staged = 0
    window.chrome ??= {}
    window.chrome.runtime = {
      getURL: () => '/autofill-core.js',
      sendMessage: async message => {
        if (message.type === 'status') {
          if (!available) return new Promise(() => {})
          await new Promise(resolve => setTimeout(resolve, 30))
          window.verified = true
          return { ok: true, data: { enabled: true, unlocked: true, session: 'test' } }
        }
        if (message.type === 'stage-candidate' && message.session === 'test' &&
            message.payload.username === 'web@example.invalid' && message.payload.password === 'Inscription fictive 2091') {
          window.staged++
          return { ok: true, data: { staged: true } }
        }
        if (message.type === 'pending-candidate' && window.staged) {
          return { ok: true, data: { pending: true, id: 'test', candidate: { origin: location.origin } } }
        }
        return { ok: false }
      },
    }
  }, available)
  await page.evaluate(await readFile('browser-extension/content-script.js', 'utf8'))
  await page.getByRole('tab', { name: 'Inscription' }).click()
  await page.locator('#cloud-password').fill('Inscription fictive 2091')
}

test('l’extension propose une seule fois l’inscription web après une pause de saisie', async ({ page }) => {
  await page.clock.install()
  const calls = await directAccount(page)
  await installSignupExtension(page)
  await expect.poll(() => page.evaluate(() => window.verified)).toBe(true)
  // La permission obtenue pendant la saisie n’est valable qu’une seconde.
  await page.clock.fastForward(1200)
  await button(page, 'Créer le compte').click()
  await expect(page.locator('[data-clave-save]')).toBeAttached()
  await expect(page.locator('#cloud-password')).toHaveValue('')
  expect(await page.evaluate(() => window.staged)).toBe(1)
  await checkRobot(page)
  await expect(page.getByLabel('Code de confirmation à 6 chiffres')).toBeVisible()
  expect(calls).toEqual(['signup'])
})

test('une extension sans réponse ne bloque pas l’inscription web au clavier', async ({ page }) => {
  const calls = await directAccount(page)
  await installSignupExtension(page, false)
  await page.locator('#cloud-password').press('Enter')
  await checkRobot(page)
  await expect(page.getByLabel('Code de confirmation à 6 chiffres')).toBeVisible()
  expect(calls).toEqual(['signup'])
  expect(await page.evaluate(() => window.staged)).toBe(0)
  await expect(page.locator('[data-clave-save]')).toHaveCount(0)
})

test('inscription web, confirmation par code et déconnexion de cette session seule', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const calls = await directAccount(page)
  await page.getByRole('tab', { name: 'Inscription' }).click()
  await page.locator('#cloud-password').fill('Inscription fictive 2091')
  await button(page, 'Créer le compte').click()
  expect(calls).toEqual([])
  await checkRobot(page)
  await expect(page.getByLabel('Code de confirmation à 6 chiffres')).toBeVisible()
  expect(await page.context().cookies(site)).toEqual([])
  await page.getByLabel('Code de confirmation à 6 chiffres').fill('000042')
  await expect(page.getByRole('heading', { name: 'Vue d’ensemble' })).toBeVisible()
  await expect(page.getByRole('navigation', { name: 'Sections du compte' }).getByRole('button')).toHaveCount(4)
  await expect(button(page, 'Revenir à Clave')).toHaveCount(0)
  await expect(page.getByText('Désactivée', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await expect(page.getByText('web@example.invalid')).toBeVisible()
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain('session-fictive')
  await button(page, 'Se déconnecter').click()
  await expect(page.getByRole('tab', { name: 'Connexion' })).toBeVisible()
  expect(calls.slice(0, 3)).toEqual(['signup', 'verify', 'user'])
  expect(calls.at(-1)).toBe('logout?scope=local')
  await page.reload()
  await expect(page.getByRole('tab', { name: 'Connexion' })).toBeVisible()
  expect(await page.context().cookies(site)).toEqual([])
})

test('la connexion web reste active au-delà de quinze minutes et à la réouverture', async ({ page, browser }) => {
  await page.clock.install()
  const calls = await directAccount(page)
  await page.locator('#cloud-password').fill('Connexion fictive 2091')
  await button(page, 'Se connecter').click()
  await checkRobot(page)
  await expect(page.getByRole('heading', { name: 'Vue d’ensemble' })).toBeVisible()
  await page.clock.fastForward(600_000)
  await button(page, 'Mode clair').click()
  await page.clock.fastForward(300_001)
  await expect.poll(() => calls.filter(path => path.endsWith('refresh_token')).length).toBeGreaterThan(1)
  await expect(page.getByText('web@example.invalid')).toBeVisible()
  expect(await page.evaluate(() => document.cookie)).toBe('')
  const saved = await page.context().storageState()
  expect(saved.cookies).toEqual([expect.objectContaining({
    name: '__Host-clave-session', httpOnly: true, secure: true, sameSite: 'Strict',
  })])
  expect(saved.cookies[0].expires).toBeGreaterThan(Date.now() / 1000)
  await page.close()
  expect(calls).not.toContain('logout?scope=local')
  const reopened = await browser.newContext({ storageState: saved })
  try {
    const next = await reopened.newPage()
    await directAccount(next, false, true)
    await expect(next.getByText('web@example.invalid')).toBeVisible()
  } finally {
    await reopened.close()
  }
})

test('la déconnexion web ferme la session des autres onglets de ce navigateur', async ({ page, context }) => {
  await directAccount(page)
  await page.locator('#cloud-password').fill('Connexion fictive 2091')
  await button(page, 'Se connecter').click()
  await checkRobot(page)
  await expect(page.getByRole('heading', { name: 'Vue d’ensemble' })).toBeVisible()
  const second = await context.newPage()
  await directAccount(second, false, true)
  await expect(second.getByText('web@example.invalid')).toBeVisible()
  await button(second, 'Se déconnecter').click()
  for (const tab of [second, page]) {
    await expect(tab.getByRole('tab', { name: 'Connexion' })).toBeVisible()
    await expect(tab.getByText('web@example.invalid')).toHaveCount(0)
  }
  expect(await context.cookies(site)).toEqual([])
})

test('une connexion web révoquée revient aux formulaires et oublie le cookie', async ({ page, context }) => {
  await context.addCookies([{
    url: site, name: '__Host-clave-session', value: 'session-revoquee', secure: true, httpOnly: true, sameSite: 'Strict',
  }])
  const calls = await directAccount(page)
  expect(calls).toEqual(['token?grant_type=refresh_token'])
  expect(await context.cookies(site)).toEqual([])
  await expect(page.getByRole('tab', { name: 'Connexion' })).toBeVisible()
})

test('connexion web avec double authentification sans accès au coffre', async ({ page }) => {
  const calls = await directAccount(page, true)
  await page.locator('#cloud-password').fill('Connexion fictive 2091')
  await button(page, 'Se connecter').click()
  await checkRobot(page)
  await expect(page.getByLabel('Code de vérification', { exact: true })).toBeVisible()
  expect(await page.context().cookies(site)).toEqual([])
  await page.getByLabel('Code de vérification', { exact: true }).fill('000042')
  await expect(page.getByRole('heading', { name: 'Vue d’ensemble' })).toBeVisible()
  await expect(button(page, 'Vue d’ensemble')).toHaveAttribute('aria-current', 'page')
  expect(calls.some(path => path.endsWith('/verify'))).toBe(true)
  await page.reload()
  await expect(page.getByText('Activée', { exact: true })).toBeVisible()
  await button(page, 'Sécurité du compte').click()
  await expect(page.getByRole('heading', { name: 'Sécurité' })).toBeVisible()
  await expect(page.getByRole('main').getByText('web@example.invalid')).toBeVisible()
  await expect(page.getByText('Activée', { exact: true })).toBeVisible()
  await button(page, 'Synchronisation').click()
  await expect(page.getByRole('heading', { name: 'Synchronisation', exact: true })).toBeVisible()
  await button(page, 'Voir les appareils').click()
  await expect(button(page, 'Appareils')).toHaveAttribute('aria-current', 'page')
  await expect(page.getByText('Mon profil › Compte › Gérer mon compte')).toBeVisible()
  await expect(button(page, 'Nommer administrateur')).toHaveCount(0)
  await button(page, 'Vue d’ensemble').click()
  await button(page, 'Actualiser l’état du compte').click()
  await expect(button(page, 'Actualiser l’état du compte')).toBeEnabled()
  await button(page, 'Voir les ordinateurs autorisés').click()
  await expect(page.getByRole('heading', { name: 'Appareils' })).toBeVisible()
  await button(page, 'Se déconnecter').click()
  await expect(page.getByRole('tab', { name: 'Connexion' })).toBeVisible()
})

for (const mfa of [false, true]) {
  test('récupération web ' + (mfa ? 'avec double authentification' : 'refusée avec le seul e-mail'), async ({ page }) => {
    const calls = await directAccount(page, mfa)
    await button(page, 'Mot de passe Cloud oublié ?').click()
    await button(page, 'Demander un code').click()
    await checkRobot(page)
    await page.getByLabel('Code e-mail à 6 chiffres').fill('000042')
    if (!mfa) {
      await expect(page.getByRole('heading', { name: 'Récupération impossible' })).toBeVisible()
      expect(calls.at(-1)).toBe('logout?scope=local')
      return
    }
    await page.getByLabel('Code de vérification', { exact: true }).fill('000042')
    await page.locator('#cloudPassword').fill('Nouveau code fictif 2091')
    expect(await page.context().cookies(site)).toEqual([])
    await page.locator('#confirmation').fill('Nouveau code fictif 2091')
    await button(page, 'Modifier le mot de passe Cloud').click()
    await expect(page.getByText(/Mot de passe Cloud modifié/)).toBeVisible()
    expect(calls.at(-1)).toBe('logout?scope=global')
  })
}

test('si le navigateur bloque la liaison initiale, le portail public propose la connexion web', async ({ page }) => {
  const local = []
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.hostname === '127.0.0.1') local.push(url.pathname)
    if (url.origin === site) expect(request.headers()['x-clave-portail']).toBeUndefined()
  })
  await servePublicPortal(page)
  await page.goto(site + '/#port=12345&theme=light&ticket=' + 'a'.repeat(64))
  await expect(page).toHaveURL(site + '/')
  await expect(page.getByRole('heading', { name: 'Se connecter' })).toBeVisible()
  await expect(page.getByText(/uniquement dans ce navigateur/)).toBeVisible()
  await expect(button(page, 'Revenir à Clave')).toHaveCount(0)
  await expect(button(page, 'Mode sombre')).toBeVisible()
  await page.getByRole('tab', { name: 'Inscription' }).click()
  await expect(page.getByText('Enregistrer cet accès dans Clave', { exact: true })).toBeVisible()
  await expect(page.getByRole('checkbox')).toHaveCount(0)
  expect(local).toEqual(['/api/ouvrir'])
})

test('un ticket refusé par Clave ne bascule pas sur une session web', async ({ page }) => {
  await servePublicPortal(page)
  await page.route('http://127.0.0.1:12345/api/ouvrir', route => route.fulfill({
    status: 403, headers: { 'Access-Control-Allow-Origin': site },
  }))
  await page.goto(site + '/#port=12345&ticket=' + 'a'.repeat(64))
  await expect(page.getByText(/Ce lien a expiré/)).toBeVisible()
  await expect(page.locator('input')).toHaveCount(0)
})

test('la vue d’activité ouverte reflète les changements distants sans changer d’onglet', async ({ page }) => {
  await connectToVault(page, true, [complete])
  for (const [tab, rows, empty] of [['Historique', 'historyRows', 'Aucun historique'], ['Corbeille', 'trash', 'Corbeille vide']]) {
    await page.getByRole('tab', { name: tab }).click()
    await expect(page.getByText(empty)).toBeVisible()
    await page.evaluate(key => {
      window[key] = [{ categorie: 'Perso', entry: { plateforme: 'Version distante' }, timestamp: 1770000000 }]
      return window.emitCloud('vault-changed', 'cloud')
    }, rows)
    await expect(page.getByText('Version distante', { exact: true })).toBeVisible()
    await page.evaluate(key => {
      window[key] = []
      return window.emitCloud('vault-changed', 'cloud')
    }, rows)
    await expect(page.getByText(empty)).toBeVisible()
  }
  await expect(page.locator('#toast')).toBeEmpty()
})

for (const dark of [true, false]) {
  test('la connexion associe le second ordinateur sans fichier en thème ' + (dark ? 'sombre' : 'clair'), async ({ page }) => {
    await connectToVault(page, dark, [approval, complete])
    const popup = pairing(page)
    await expect(popup).toContainText('Le premier ordinateur peut rester éteint')
    const code = popup.getByLabel(/Code de l’application d’authentification/)
    await expect(code).toBeVisible()
    await expect(popup.locator('.cloud-code-cell')).toHaveCount(6)
    await expect(button(page, 'Perso, 1 accès')).toBeVisible()
    await expect(button(page, 'Synchronisation, Code requis')).toBeVisible()
    expect(await page.evaluate(() => window.operations)).toEqual(['connecter'])
    await code.fill('000 042')
    await code.press('Enter')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(await page.evaluate(() => window.operations)).toEqual([
      'connecter', { valider_association: { demande: 'demande-fictive', facteur: 'principal', code: '000042' } },
    ])
    expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain('000042')
    await expect(button(page, 'Synchronisation, À jour')).toBeVisible()
    await expect(page.getByText(/comparaison|attente/i)).toHaveCount(0)
    await page.evaluate(() => {
      window.categories.Travail = [{ plateforme: 'Accès distant', email: 'distant@example.invalid', mdp: 'autre valeur fictive' }]
      window.emitCloud('vault-changed', 'cloud')
    })
    await expect(button(page, 'Travail, 1 accès')).toBeVisible()
    await expect(button(page, 'Perso, 1 accès')).toBeVisible()
    await expect(page.locator('#toast')).toBeEmpty()
    expect(await page.evaluate(() => window.calls.filter(c => c.leaked).map(c => c.command))).toEqual(['unlock'])
  })
}

for (const dark of [true, false]) {
  test('une session par e-mail explique les droits de sauvegarde en thème ' + (dark ? 'sombre' : 'clair'), async ({ page }) => {
    await connectToVault(page, dark, [{ ...complete, admin: true, validation_requise: true }])
    await page.locator('#settings-button').click()
    await button(page, 'Sauvegarde').click()
    await expect(page.getByText(/puis reconnectez-vous pour consulter les sauvegardes/)).toBeVisible()
    await expect(button(page, 'Voir les sauvegardes')).toHaveCount(0)
  })

  test('restauration Cloud avec confirmation en thème ' + (dark ? 'sombre' : 'clair'), async ({ page }) => {
    const admin = { ...complete, admin: true }
    const point = { day_utc: '2026-12-30', revision: '2', epoch: '1', sha256: 'a'.repeat(64) }
    await connectToVault(page, dark, [admin, { ...admin, etat: 'sauvegardes', points: [point] }, { ...admin, etat: 'restaure' }])
    await page.locator('#settings-button').click()
    await button(page, 'Sauvegarde').click()
    await button(page, 'Voir les sauvegardes').click()
    await expect(page.getByText('30 décembre 2026')).toBeVisible()
    await button(page, 'Restaurer').click()
    await expect(page.getByText(/l’adresse e-mail a changé seront ignorés/)).toBeVisible()
    await button(page, 'Annuler').click()
    await button(page, 'Restaurer').click()
    await button(page, 'Confirmer la restauration').click()
    await expect(page.getByText('Sauvegarde restaurée et synchronisée.')).toBeVisible()
    expect(await page.evaluate(() => window.operations)).toEqual(['connecter', 'sauvegardes', { restaurer_point: point }])
  })

  test('le premier ordinateur ne demande aucune préparation en thème ' + (dark ? 'sombre' : 'clair'), async ({ page }) => {
    const admin = { ...complete, admin: true }
    await connectToVault(page, dark, [admin])
    await page.evaluate(() => window.emitCloud('demande-association'))
    await expect(pairing(page)).toHaveCount(0)
    await page.locator('#settings-button').click()
    await button(page, 'Sauvegarde').click()
    await expect(page.locator('#settings-export-vault')).toBeVisible()
    await expect(page.getByRole('article', { name: 'Clave Cloud' })).toHaveCount(0)
    await button(page, 'Synchronisation').click()
    await expect(page.locator('#settings-export-vault')).toHaveCount(0)
    await expect(page.getByText(/Le premier ordinateur peut rester éteint/)).toBeVisible()
    await expect(button(page, 'Préparer un ajout')).toHaveCount(0)
    await expect(page.locator('#cloud-verification-code')).toHaveCount(0)
    expect(await page.evaluate(() => window.operations)).toEqual(['connecter'])
  })
}

test('un ancien coffre non migré propose de réessayer sans attente en boucle', async ({ page }) => {
  await page.clock.install()
  await connectToVault(page, true, [{ etat: 'indisponible', disponible: true }, approval])
  await expect(page.getByText(/se synchroniser une fois après la mise à jour/)).toBeVisible()
  await page.clock.runFor(10_000)
  expect(await page.evaluate(() => window.operations)).toEqual(['connecter'])
  await button(page, 'Réessayer').click()
  await expect(pairing(page).getByRole('textbox')).toBeVisible()
  expect(await page.evaluate(() => window.operations)).toEqual(['connecter', 'connecter'])
})

test('une panne d’association conserve le statut à jour et déclenche une nouvelle tentative', async ({ page }) => {
  await page.clock.install()
  const admin = { ...complete, admin: true }
  await connectToVault(page, true, [{ ...admin, etat: 'association_indisponible', derniere: 1800000000 }, admin])
  await expect(page.getByRole('button', { name: /^Synchronisation, À jour · \d\d:\d\d$/ })).toBeVisible()
  await expect(pairing(page)).toHaveCount(0)
  await page.clock.runFor(4500)
  await expect(button(page, 'Synchronisation, À jour')).toBeVisible()
  expect(await page.evaluate(() => window.operations)).toEqual(['connecter', 'reprendre'])
})

test('un autre mot de passe maître se saisit localement après le code, sans rejouer le facteur', async ({ page }) => {
  const local = { ...approval, liaison: { phase: 'mot_de_passe' } }
  await connectToVault(page, true, [approval, local, { ...local, etat: 'mot_de_passe_incorrect' }, complete])
  await page.locator('#cloud-verification-code').fill('000042')
  await button(page, 'Autoriser').click()
  const master = pairing(page).getByLabel('Mot de passe maître du premier ordinateur')
  await master.fill('incorrect')
  await button(page, 'Synchroniser').click()
  await expect(master).toHaveValue('')
  await expect(page.getByRole('alert')).toContainText('Impossible d’ouvrir')
  await master.fill('autre secret de test')
  await button(page, 'Synchroniser').click()
  await expect(button(page, 'Synchronisation, À jour')).toBeVisible()
  expect(await page.evaluate(() => window.operations.filter(o => o.valider_association).length)).toBe(1)
  await page.evaluate(() => { window.syncStatus = 'actif' })
  await button(page, 'Verrouiller le coffre').first().click()
  await unlock(page)
  await expect(pairing(page)).toHaveCount(0)
  expect(await page.evaluate(() => window.operations.length)).toBe(4)
})

test('un code incorrect laisse la demande ouverte et permet de choisir l’application de secours', async ({ page }) => {
  const appareils = [...approval.liaison.appareils, { id: 'secours', name: 'Secours' }]
  await connectToVault(page, false, [{ ...approval, liaison: { ...approval.liaison, appareils } }, { etat: 'accepte', actif: true }])
  const code = page.locator('#cloud-verification-code')
  await page.getByLabel('Secours').check()
  await code.fill('0042')
  await button(page, 'Autoriser').click()
  await expect(page.getByRole('alert')).toContainText('6 chiffres')
  expect(await page.evaluate(() => window.operations)).toEqual(['connecter'])
  await code.fill('123456')
  await button(page, 'Autoriser').click()
  await expect(page.getByRole('alert')).toContainText('incorrect')
  await expect(code).toHaveValue('')
  await expect(page.locator('.cloud-code-cell')).toHaveText(['', '', '', '', '', ''])
  await code.fill('000042')
  await button(page, 'Autoriser').click()
  await expect(page.locator('#cloud-pairing-title')).toHaveCount(0)
  expect(await page.evaluate(() => window.operations.at(-1).valider_association.facteur)).toBe('secours')
})

test('annuler ne valide aucune demande', async ({ page }) => {
  await connectToVault(page, true, [approval, { etat: 'annule', actif: true }])
  await button(page, 'Annuler').click()
  await expect(page.locator('#cloud-pairing-title')).toHaveCount(0)
  expect(await page.evaluate(() => window.operations)).toEqual(['connecter', { association: 'annuler' }])
})

test('une demande expirée disparaît sans envoyer le code ni bloquer le coffre', async ({ page }) => {
  await page.clock.install()
  await page.addInitScript(() => localStorage.setItem('clave-auto-lock-delay', '0'))
  await connectToVault(page, true, [approval])
  await page.locator('#cloud-verification-code').fill('000042')
  // Laisser tourner le contrôle de veille pour isoler l’expiration de la demande.
  await page.clock.runFor(300_001)
  await expect(page.locator('#cloud-pairing-title')).toHaveCount(0)
  await expect(button(page, 'Perso, 1 accès')).toBeVisible()
  expect(await page.evaluate(() => window.operations)).toEqual(['connecter'])
})

test('le verrouillage interrompt l’association et retire le code', async ({ page }) => {
  await connectToVault(page, false, [approval])
  await page.locator('#task-slot #cloud-verification-code').fill('000042')
  await button(page, 'Verrouiller le coffre').first().click()
  await expect(page.locator('#master-password')).toBeVisible()
  await expect(page.locator('#cloud-verification-code')).toHaveCount(0)
  await page.evaluate(() => window.emitCloud('demande-association'))
  expect(await page.evaluate(() => window.operations)).toEqual(['connecter'])
})

test('la connexion depuis le mode local et la déconnexion actualisent le coffre ouvert', async ({ page }) => {
  await start(page)
  await unlock(page)
  await expect(page.locator('#cloud-account')).toContainText('Mode local')
  await page.evaluate(reply => {
    window.syncStatus = 'pret'
    window.outcomes = [reply]
  }, complete)
  const web = await openPortal(page)
  await fill(web)
  await button(web, 'Se connecter').click()
  await expect(page.getByText('compte@example.invalid', { exact: true })).toBeVisible()
  await expect(page.getByText('Cloud actif', { exact: true })).toBeVisible()
  await button(page, 'Retour au coffre').click()
  await expect(page.locator('#cloud-account')).toContainText('Compte connecté')
  await expect(button(page, 'Synchronisation, À jour')).toBeVisible()
  await expect(web.getByRole('definition').filter({ hasText: 'compte@example.invalid' })).toBeVisible()
  await button(web, 'Se déconnecter sur cet appareil').click()
  await expect(page.locator('#cloud-account')).toContainText('Mode local')
  await expect(button(page, 'Synchronisation, À jour')).toHaveCount(0)
  expect(await page.evaluate(() => window.operations)).toEqual(['connecter'])
})

for (const dark of [true, false]) {
  test('après une modification distante, seul le réglage d’association signale le mot de passe requis en thème ' + (dark ? 'sombre' : 'clair'), async ({ page }) => {
    await start(page, { dark, initial: 'connecte_persistant' })
    await page.evaluate(() => { window.syncStatus = 'actif' })
    await unlock(page)
    await page.evaluate(report => {
      window.categories = { Perso: [{ plateforme: 'Accès distant', email: 'distant@example.invalid', mdp: 'valeur fictive' }] }
      window.emitCloud('vault-changed', 'cloud')
      window.emitCloud('rapport-cloud', report)
    }, { ...complete, admin: true, etat: 'ouverture_requise', derniere: 1800000000 })
    await expect(button(page, 'Perso, 1 accès')).toBeVisible()
    const indicator = page.getByRole('button', { name: /^Synchronisation,/ })
    await expect(indicator).toHaveAccessibleName(/^Synchronisation, À jour · \d\d:\d\d$/)
    await expect(indicator).toHaveAttribute('data-state', 'ready')
    await indicator.click()
    await expect(page.getByRole('article', { name: 'Clave Cloud' })).toContainText('Pour permettre la connexion d’un nouvel ordinateur')
    expect(await page.evaluate(() => window.operations)).toEqual([])
  })

  test('la barre latérale suit le canal et ouvre les réglages sans notification en thème ' + (dark ? 'sombre' : 'clair'), async ({ page }) => {
    await start(page, { dark, initial: 'connecte_persistant' })
    await page.evaluate(() => { window.syncStatus = 'actif' })
    await unlock(page)
    const indicator = page.getByRole('button', { name: /^Synchronisation,/ })
    const emit = (event, payload) => page.evaluate(([name, data]) => window.emitCloud(name, data), [event, payload])
    await expect(indicator).toHaveText(/Connexion…/)
    await emit('realtime-cloud', 'abonne')
    await emit('rapport-cloud', { ...complete, derniere: 1800000000 })
    await expect(indicator).toHaveAccessibleName(/^Synchronisation, À jour · \d\d:\d\d$/)
    await emit('realtime-cloud', 'distant')
    await emit('auto-cloud', true)
    await expect(indicator).toContainText('En cours…')
    await expect(indicator.locator('.spin')).toHaveCSS('animation-name', 'none')
    await emit('auto-cloud', false)
    await emit('rapport-cloud', { ...complete, etat: 'hors_ligne' })
    await expect(indicator).toContainText('Hors ligne')
    await emit('rapport-cloud', complete)
    await emit('realtime-cloud', 'reconnexion')
    await expect(indicator).toContainText('Reconnexion…')
    await emit('realtime-cloud', 'abonne')
    await expect(indicator).toContainText('À jour')
    await emit('rapport-cloud', { ...complete, etat: 'acces' })
    await expect(indicator).toContainText('Accès refusé')
    await expect(page.locator('#toast')).toBeEmpty()
    await page.setViewportSize({ width: 900, height: 680 })
    await expect(indicator.locator('svg').first()).toBeVisible()
    await expect(indicator).toHaveAccessibleName('Synchronisation, Accès refusé')
    await indicator.click()
    await expect(page.getByRole('heading', { name: 'Ordinateurs et synchronisation' })).toBeVisible()
    await expect(page.getByText(/Accès refusé\./)).toBeVisible()
    expect(await page.evaluate(() => window.operations)).toEqual([])
    await button(page, 'Verrouiller').click()
    await expect(page.locator('#master-password')).toBeVisible()
    await emit('rapport-cloud', complete)
    await expect(indicator).toHaveCount(0)
  })
}

test('une session mémorisée démarre sans passer par l’écran du compte', async ({ page }) => {
  await start(page, { initial: 'connecte_persistant' })
  await page.evaluate(reply => {
    window.syncStatus = 'pret'
    window.outcomes = [reply]
  }, complete)
  await unlock(page)
  await expect.poll(() => page.evaluate(() => window.operations)).toEqual(['connecter'])
  await expect(page.locator('#cloud-pairing-title')).toHaveCount(0)
  await button(page, 'Verrouiller le coffre').first().click()
  await expect(page.locator('#master-password')).toBeVisible()
  await page.evaluate(() => { window.syncStatus = 'actif' })
  await unlock(page)
  await expect.poll(() => syncChecks(page)).toBe(2)
  expect(await page.evaluate(() => window.operations)).toEqual(['connecter'])
})

test('un coffre déjà lié reste silencieux avant l’ouverture', async ({ page }) => {
  await start(page, { initial: 'connecte' })
  await page.evaluate(() => { window.syncStatus = 'actif' })
  await expect(button(page, 'Compte Cloud')).toHaveCount(0)
  await expect(page.locator('.cloud-account')).toHaveCount(0)
  await expect(page.locator('#master-password')).toBeVisible()
  await expect(page.getByText(/synchronis/i)).toHaveCount(0)
  expect(await page.evaluate(() => window.operations)).toEqual([])
})

test('si le premier rapport a été manqué, la reprise ne lance aucune association', async ({ page }) => {
  await page.clock.install()
  await start(page, { initial: 'connecte_persistant' })
  await page.evaluate(reply => {
    window.syncStatus = 'actif'
    window.outcomes = [reply]
  }, { ...complete, admin: true })
  await unlock(page)
  await expect(button(page, 'Synchronisation, Connexion…')).toBeVisible()
  await page.clock.runFor(15_100)
  await expect(button(page, 'Synchronisation, À jour')).toBeVisible()
  expect(await page.evaluate(() => window.listensToCloud('demande-association'))).toBe(false)
  await page.clock.runFor(16_000)
  expect(await page.evaluate(() => window.operations)).toEqual(['reprendre'])
})

test('la première synchronisation reprend au retour du réseau sans nouvelle action', async ({ page }) => {
  await connectToVault(page, true, [{ etat: 'hors_ligne', actif: false, disponible: true }, complete])
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect.poll(() => page.evaluate(() => window.operations)).toEqual(['connecter', 'connecter'])
  await expect(page.locator('#cloud-pairing-title')).toHaveCount(0)
})

test('un compte occupé au déverrouillage ne bloque pas la première association du Mac', async ({ page }) => {
  await start(page, { initial: 'connecte_temporaire' })
  await page.evaluate(reply => {
    window.checkBusy = true
    window.syncStatus = 'pret'
    window.outcomes = [{ etat: 'trousseau_mac', disponible: true }, reply]
  }, complete)
  await unlock(page)
  await button(page, 'Utiliser le trousseau de session').click()
  await expect(button(page, 'Synchronisation, À jour')).toBeVisible()
  expect(await page.evaluate(() => window.operations)).toEqual(['connecter', 'connecter_avec_trousseau'])
})

test('Actualiser distingue une reprise en attente et relance l’association dès que le compte est prêt', async ({ page }) => {
  await start(page, { initial: 'connecte_temporaire', dark: false })
  await page.evaluate(() => {
    window.syncStatus = 'pret'
    window.accountReply = 'en_attente'
  })
  await unlock(page)
  await page.locator('#settings-button').click()
  await button(page, 'Synchronisation').click()
  const cloud = page.getByRole('article', { name: 'Clave Cloud' })
  await expect(cloud).toContainText('Renouvellement de la session')
  await expect(page.getByText(/Connectez-vous à Clave Cloud/)).toHaveCount(0)
  await page.evaluate(reply => {
    window.accountReply = null
    window.outcomes = [reply]
  }, complete)
  await button(page, 'Actualiser les ordinateurs').click()
  await expect(button(page, 'Synchroniser maintenant')).toBeEnabled()
  expect(await page.evaluate(() => window.operations)).toEqual(['connecter', 'connecter'])
})

test('le portail ne supprime le compte qu’après confirmation du mot de passe Cloud', async ({ page }) => {
  await start(page, { initial: 'connecte_persistant', dark: false })
  await unlock(page)
  const web = await openPortal(page)
  await button(web, 'Supprimer ce compte').click()
  await web.locator('#deletePassword').fill('incorrect')
  await button(web, 'Supprimer définitivement').click()
  await expect(web.getByText('Mot de passe Cloud incorrect.')).toBeVisible()
  await web.locator('#deletePassword').fill('compte-fictif')
  await button(web, 'Supprimer définitivement').click()
  await expect(web.getByText(/Compte Cloud supprimé/)).toBeVisible()
})

test('la suppression du compte dans le profil exige le mot de passe Cloud', async ({ page }) => {
  await start(page, { initial: 'connecte_persistant' })
  await unlock(page)
  await page.locator('#cloud-account').click()
  await page.getByRole('tab', { name: 'Compte' }).click()
  await button(page, 'Supprimer ce compte').click()
  await page.locator('#deletePassword').fill('incorrect')
  await button(page, 'Supprimer définitivement').click()
  await expect(page.getByText('Mot de passe Cloud incorrect.')).toBeVisible()
  await expect(page.locator('#deletePassword')).toHaveValue('')
  await page.locator('#deletePassword').fill('compte-fictif')
  await button(page, 'Supprimer définitivement').click()
  await expect(button(page, 'Se connecter dans le navigateur')).toBeVisible()
})

test('sans application la synchronisation demande un code par e-mail', async ({ page }) => {
  await start(page, { initial: 'connecte_persistant' })
  await unlock(page)
  await button(page, 'Synchronisation, À configurer').click()
  await expect(page.getByRole('article', { name: 'Clave Cloud' })).toContainText('code par e-mail')
  await page.evaluate(() => {
    window.outcomes = [
      { etat: 'association', liaison: { phase: 'validation', demande: 'session-email', appareils: [] } },
      { etat: 'termine', actif: true },
    ]
  })
  await button(page, 'Synchroniser ce coffre').click()
  await expect(page.getByText(/envoyé à l’adresse e-mail de votre compte/)).toBeVisible()
  await page.locator('#cloud-verification-code').fill('999999')
  await button(page, 'Autoriser').click()
  await expect(page.getByText('Code e-mail incorrect.')).toBeVisible()
  await page.locator('#cloud-verification-code').fill('000042')
  await button(page, 'Autoriser').click()
  await expect(button(page, 'Synchroniser maintenant')).toBeEnabled()
})

test('un nettoyage bloqué ne se transforme pas en demande de connexion après actualisation', async ({ page }) => {
  await start(page, { initial: 'effacement_incomplet' })
  await unlock(page)
  await page.locator('#settings-button').click()
  await button(page, 'Synchronisation').click()
  await button(page, 'Actualiser les ordinateurs').click()
  await expect(page.getByRole('article', { name: 'Clave Cloud' })).toContainText('La déconnexion n’a pas pu être confirmée')
  await expect(page.getByText(/Connectez-vous à Clave Cloud/)).toHaveCount(0)
  expect(await page.evaluate(() => window.operations)).toEqual([])
})

test('le verrouillage annule la reprise de session planifiée', async ({ page }) => {
  await page.clock.install()
  await start(page, { initial: 'en_attente' })
  await unlock(page)
  await expect(button(page, 'Synchronisation, En attente')).toBeVisible()
  await button(page, 'Verrouiller le coffre').first().click()
  await expect(page.locator('#master-password')).toBeVisible()
  await page.clock.runFor(16_000)
  expect(await syncChecks(page)).toBe(1)
  expect(await page.evaluate(() => window.operations)).toEqual([])
})

for (const dark of [true, false]) {
  test('le Mac peut choisir le trousseau de session ' + (dark ? 'au déverrouillage' : 'depuis Synchronisation'), async ({ page }) => {
    const choice = 'Utiliser le trousseau de session'
    await connectToVault(page, dark, [
      { etat: 'trousseau_mac', actif: false, disponible: true },
      approval, complete,
    ])
    await expect(button(page, choice)).toBeEnabled()
    await expect(page.getByText(/La demande expire après cinq minutes/)).toHaveCount(0)
    if (!dark) {
      await button(page, 'Plus tard').click()
      await page.locator('#settings-button').click()
      await button(page, 'Synchronisation').click()
      await expect(page.getByText(/Synchronisation désactivée/)).toHaveCount(0)
      await expect(button(page, 'Synchroniser ce coffre')).toHaveCount(0)
    }
    expect(await page.evaluate(() => window.operations)).toEqual(['connecter'])
    await button(page, choice).click()
    await expect(pairing(page)).toBeVisible()
    await page.locator('#cloud-verification-code').fill('000042')
    await button(page, 'Autoriser').click()
    await expect.poll(() => page.evaluate(() => window.operations)).toEqual([
      'connecter', 'connecter_avec_trousseau', { valider_association: { demande: 'demande-fictive', facteur: 'principal', code: '000042' } },
    ])
    await expect(pairing(page)).toHaveCount(0)
  })
}

test('un trousseau verrouillé permet de réessayer sans changer de trousseau', async ({ page }) => {
  await connectToVault(page, true, [{ etat: 'trousseau', actif: false, disponible: true }, complete])
  await expect(page.getByText(/Déverrouillez-le et autorisez Clave/)).toBeVisible()
  await expect(button(page, 'Utiliser le trousseau de session')).toHaveCount(0)
  await button(page, 'Réessayer').click()
  await expect(page.locator('#cloud-pairing-title')).toHaveCount(0)
  expect(await page.evaluate(() => window.operations)).toEqual(['connecter', 'connecter'])
})

test('une pause volontaire reste en vigueur après le déverrouillage', async ({ page }) => {
  await start(page, { initial: 'connecte_persistant' })
  await page.evaluate(() => { window.syncStatus = 'suspendu' })
  await expect(button(page, 'Compte Cloud')).toHaveCount(0)
  await unlock(page)
  await expect(button(page, 'Synchronisation, En pause')).toBeVisible()
  await page.locator('#settings-button').click()
  await button(page, 'Synchronisation').click()
  await expect(button(page, 'Reprendre la synchronisation')).toBeEnabled()
  expect(await page.evaluate(() => window.operations)).toEqual([])
  await page.evaluate(reply => { window.outcomes = [reply] }, complete)
  await button(page, 'Reprendre la synchronisation').click()
  await expect(button(page, 'Synchroniser maintenant')).toBeEnabled()
  await expect(page.getByText('Synchronisation terminée.')).toHaveCount(0)
  expect(await page.evaluate(() => window.operations)).toEqual(['reactiver'])
})

test('le coffre local reste accessible si une fusion est impossible', async ({ page }) => {
  await connectToVault(page, false, [{ etat: 'incompatible' }])
  await expect(page.getByText(/Vos accès locaux sont conservés/)).toBeVisible()
  await button(page, 'Retour au coffre').click()
  await expect(button(page, 'Perso, 1 accès')).toBeVisible()
  expect(await page.evaluate(() => window.operations)).toEqual(['connecter'])
})

test('sur un ordinateur neuf, le kit local précède la demande d’accès', async ({ page }) => {
  await start(page, { configured: false })
  await page.evaluate(reply => {
    window.syncStatus = 'pret'
    window.outcomes = [reply]
  }, approval)
  const web = await openPortal(page)
  await fill(web)
  await button(web, 'Se connecter').click()
  await expect(web.getByRole('heading', { name: 'Compte Cloud connecté' })).toBeVisible()
  await expect(button(page, 'Compte Cloud')).toHaveCount(0)
  await expect(page.getByText('Protéger cet ordinateur')).toBeVisible()
  await page.locator('#master-password').fill('Nouveau-Secret-1')
  await button(page, 'Créer le coffre').click()
  await expect(page.locator('#recovery-key-value')).toBeVisible()
  await expect(pairing(page)).toHaveCount(0)
  expect(await page.evaluate(() => window.operations)).toEqual([])
  await page.locator('#recovery-kit-saved').check()
  await page.locator('#confirm-recovery-kit').click()
  await expect.poll(() => page.evaluate(() => window.operations)).toEqual(['connecter'])
  await expect(pairing(page).getByLabel(/Code de l’application d’authentification/)).toBeVisible()
})
async function fill(page, email = 'compte@example.invalid') {
  await page.getByLabel('Adresse e-mail').fill(email)
  await page.getByLabel('Mot de passe Cloud').fill('compte-fictif')
}

async function register(page, { freeze, dark } = {}) {
  if (freeze) await page.clock.install({ time: new Date('2026-01-01T10:00:00Z') })
  await start(page, { configured: false, dark })
  page = await openPortal(page)
  await page.getByRole('tab', { name: 'Inscription' }).click()
  await fill(page)
  if (freeze) await page.clock.pauseAt(new Date('2026-01-01T10:01:00Z'))
  await button(page, 'Créer le compte').click()
  await expect(page.getByLabel('Code de confirmation')).toBeVisible()
  return page
}

async function verify(page, value) {
  await page.getByLabel('Code de confirmation').fill(value)
}

// L’envoi automatique suit l’animation du sixième chiffre, même sous horloge figée.
const submissionDelay = 200
async function verifyFrozen(page, value) {
  await verify(page, value)
  await page.clock.fastForward(submissionDelay)
}

const callsTo = (page, name) => desktop(page).evaluate(name => window.calls.filter(c => c.command === name).length, name)

test('demo:connexion propose la fiche Clave et permet de reporter la validation en deux étapes', async ({ page }) => {
  await start(page)
  const web = await page.context().newPage()
  const port = new URL(page.url()).port
  await web.goto(`/portail/#port=${port}&theme=dark&inscription=1&ticket=${'a'.repeat(64)}`)
  await expect(web.getByRole('heading', { name: 'Créer un compte' })).toBeVisible()
  await expect(web).toHaveURL(/\/portail\/$/)
  await expect(web.getByText(/restera disponible après cet essai/)).toBeVisible()
  const save = web.getByRole('checkbox', { name: 'Enregistrer cet accès dans Clave' })
  await expect(save).not.toBeChecked()
  await save.check()
  await button(web, 'Mode clair').click()
  await fill(web)
  expect(await callsTo(page, 'creer_compte_cloud')).toBe(0)
  await button(web, 'Créer le compte').click()
  await expect(web.getByLabel('Code de confirmation')).toBeVisible()
  expect(await page.evaluate(() => window.calls.filter(c => c.command === 'creer_compte_cloud').map(c => c.fields)))
    .toEqual([['email', 'motDePasseCloud', 'enregistrer']])
  await verify(web, '000042')
  await expect(web.getByRole('heading', { name: 'Vue d’ensemble' })).toBeVisible()
  await expect(web.getByText(/Les modifications du compte sont réelles/)).toBeVisible()
  await expect(web.getByText(/L’accès Clave a été enregistré/)).toBeVisible()
  const offer = web.getByRole('heading', { name: 'Activer la validation en deux étapes ?' })
  await expect(offer).toBeVisible()
  await button(web, 'Plus tard').click()
  await expect(offer).toHaveCount(0)
  await expect(button(web, 'Configurer la vérification en deux étapes')).toBeVisible()
  expect(await callsTo(page, 'associer_appareil_cloud')).toBe(0)
  await button(web, 'Se déconnecter sur cet appareil').click()
  await fill(web)
  await button(web, 'Se connecter').click()
  await expect(web.getByRole('heading', { name: 'Vue d’ensemble' })).toBeVisible()
  await expect(offer).toHaveCount(0)
  await button(web, 'Terminer l’essai').click()
  await expect(web.getByRole('heading', { name: 'Essai terminé' })).toBeVisible()
})

test('l’inscription mesure les caractères Unicode et les octets avant le pont natif, sans troncature', async ({ page }) => {
  const expectedPassword = '  ' + '🔐'.repeat(10) + '  '
  await start(page, { expectedPassword })
  await unlock(page)
  page = await openPortal(page)
  await page.getByRole('tab', { name: 'Inscription' }).click()
  await fill(page)
  const field = page.getByLabel('Mot de passe Cloud')
  for (const [value, message] of [
    ['🔐'.repeat(11), '12 caractères'],
    [' '.repeat(12), '12 caractères'],
    ['界'.repeat(25), '72 octets'],
    ['a'.repeat(73), '72 octets'],
  ]) {
    await field.fill(value)
    await button(page, 'Créer le compte').click()
    await expect(page.getByRole('alert')).toContainText(message)
    await expect(field).toBeFocused()
  }
  expect(await callsTo(page, 'creer_compte_cloud')).toBe(0)
  await field.fill(expectedPassword)
  await button(page, 'Créer le compte').click()
  await expect(page.getByLabel('Code de confirmation')).toBeVisible()
  expect(await callsTo(page, 'creer_compte_cloud')).toBe(1)
})

test('coller plusieurs lignes ne soumet jamais un mot de passe transformé', async ({ page }) => {
  await start(page)
  await unlock(page)
  page = await openPortal(page)
  await fill(page)
  const field = page.getByLabel('Mot de passe Cloud')
  const cancelled = await field.evaluate(input => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', 'première ligne\r\nseconde ligne')
    return !input.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
  })
  expect(cancelled).toBe(true)
  await expect(field).toHaveValue('')
  await expect(page.getByRole('alert')).toContainText('saut de ligne')
  await button(page, 'Se connecter').click()
  expect(await callsTo(page, 'connecter_cloud')).toBe(0)
})

test('un ancien compte peut se connecter malgré un avertissement de robustesse', async ({ page }) => {
  const expectedPassword = ' ancien '
  await start(page, { configured: false, expectedPassword, weak: true, dark: false })
  page = await openPortal(page)
  await fill(page)
  await page.getByLabel('Mot de passe Cloud').fill(expectedPassword)
  await button(page, 'Se connecter').click()
  await expect(page.getByText('Compte Cloud connecté')).toBeVisible()
  await expect(page.getByText(/renforcer votre mot de passe Cloud/)).toBeVisible()
  await expect(button(page, 'Rester connecté sur cet appareil')).toHaveCount(0)
  await button(page, 'Se déconnecter sur cet appareil').click()
  await expect(page.getByLabel('Mot de passe Cloud')).toHaveValue('')
  expect(await callsTo(page, 'creer_compte_cloud')).toBe(0)
  expect(await callsTo(page, 'unlock')).toBe(0)
})

test('inscription et confirmation avant la création du coffre local', async ({ page }) => {
  page = await register(page, { dark: false, freeze: true })
  const resend = button(page, 'Renvoyer le code')
  await expect(resend).toBeDisabled()
  await page.clock.fastForward(61_000)
  await expect(resend).toBeEnabled()
  await page.getByLabel('Code de confirmation').fill('000042')
  await resend.click()
  await expect(resend).toBeDisabled()
  await page.clock.fastForward(submissionDelay)
  expect(await callsTo(page, 'confirmer_email_cloud')).toBe(0)
  await expect(page.getByLabel('Code de confirmation')).toHaveValue('')
  await expect(page.getByRole('main').getByRole('status')).toContainText('nouveau code')
  await verifyFrozen(page, '000042')
  await expect(page.getByRole('alert')).toContainText('Code incorrect')
  await verifyFrozen(page, '012345')
  await expect(page.getByRole('alert')).toContainText('Code incorrect')
  await expect(page.getByLabel('Code de confirmation')).toHaveValue('')
  await verifyFrozen(page, '123456')
  await expect(page.getByRole('heading', { name: 'Compte Cloud connecté' })).toBeVisible()
  await button(page, 'Revenir à Clave').click()
  await expect(page.getByText('Vous pouvez fermer cet onglet.')).toBeVisible()
  page = desktop(page)
  await expect(page.getByRole('heading', { name: 'Protéger cet ordinateur' })).toBeVisible()
  expect(await desktop(page).evaluate(() => window.calls.some(c => ['charger', 'unlock', 'setup_master_password'].includes(c.command)))).toBe(false)
  expect(await desktop(page).evaluate(() => window.calls.filter(c => c.command === 'renvoyer_code_cloud').length)).toBe(1)
})

for (const configured of [true, false]) {
  test(`enregistrement facultatif à l’inscription, coffre ${configured ? 'ouvert' : 'à créer'}`, async ({ page }) => {
    await start(page, { configured, dark: configured })
    if (configured) await unlock(page)
    page = await openPortal(page)
    const save = page.getByRole('checkbox', { name: 'Enregistrer cet accès dans Clave' })
    await expect(save).toHaveCount(0)
    await page.getByRole('tab', { name: 'Inscription' }).click()
    await expect(save).not.toBeChecked()
    await save.check()
    await fill(page)
    await button(page, 'Créer le compte').click()
    const code = page.getByLabel('Code de confirmation')
    await code.fill('111111')
    await expect(page.getByRole('alert')).toContainText('incorrect')
    await code.fill('000042')
    await expect(page.getByText(configured ? /L’accès Clave a été enregistré/ : /Ouvrez votre coffre dans les 10 minutes/)).toBeVisible()
    expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain('compte-fictif')
    expect(await desktop(page).evaluate(() => window.calls.filter(c => c.command === 'confirmer_email_cloud').map(c => c.fields))).toEqual([['email', 'code'], ['email', 'code']])
  })
}

test('le sixième chiffre confirme l’adresse une seule fois, sans troncature ni perte des zéros', async ({ page }) => {
  page = await register(page, { freeze: true })
  const code = page.getByLabel('Code de confirmation')
  await expect(button(page, 'Confirmer le code')).toHaveCount(0)
  for (const invalid of ['', '00004', '0000429', '00004200', '00x042', '１２３４５６', '00-042']) {
    await verifyFrozen(page, invalid)
    await code.press('Enter')
    await expect(page.getByRole('alert')).toContainText('6 chiffres')
  }
  await code.pressSequentially('00004')
  await page.clock.fastForward(submissionDelay)
  expect(await callsTo(page, 'confirmer_email_cloud')).toBe(0)
  await code.press('2')
  await page.clock.fastForward(submissionDelay)
  await expect(page.getByRole('heading', { name: 'Compte Cloud connecté' })).toBeVisible()
  expect(await callsTo(page, 'confirmer_email_cloud')).toBe(1)
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain('000042')
})

test('une correction annule l’envoi prévu et Entrée ne soumet pas deux fois le code e-mail', async ({ page }) => {
  page = await register(page, { freeze: true })
  const code = page.getByLabel('Code de confirmation')
  await code.fill('000043')
  await code.press('Backspace')
  await page.clock.fastForward(submissionDelay)
  expect(await callsTo(page, 'confirmer_email_cloud')).toBe(0)
  await code.press('2')
  await code.press('Enter')
  await expect(page.getByRole('heading', { name: 'Compte Cloud connecté' })).toBeVisible()
  await page.clock.fastForward(submissionDelay)
  expect(await callsTo(page, 'confirmer_email_cloud')).toBe(1)
})

test('le code reste utilisable juste avant une heure', async ({ page }) => {
  page = await register(page, { freeze: true })
  await desktop(page).evaluate(delay => window.ageCode(3_599_999 - delay), submissionDelay)
  await verifyFrozen(page, '000042')
  await expect(page.getByRole('heading', { name: 'Compte Cloud connecté' })).toBeVisible()
})

test('à une heure le code expire, le coffre reste fermé et le renvoi fonctionne', async ({ page }) => {
  page = await register(page, { freeze: true })
  await desktop(page).evaluate(() => window.ageCode(3_600_000))
  await page.clock.fastForward(61_000)
  const code = page.getByLabel('Code de confirmation')
  await verifyFrozen(page, '000042')
  await expect(page.getByRole('alert')).toContainText('expiré')
  await expect(code).toHaveValue('')
  await button(page, 'Renvoyer le code').click()
  await code.fill('123 456')
  await expect(code).toHaveValue('123456')
  await page.clock.fastForward(submissionDelay)
  await expect(page.getByRole('heading', { name: 'Compte Cloud connecté' })).toBeVisible()
  // Le titre apparaît avant les deux lectures du profil et de la synchronisation.
  // Garder les routes du portail en place jusqu’à la fin de ces lectures.
  await expect(page.getByRole('complementary', { name: 'Mon compte' }).getByRole('definition')).toContainText('@')
  await expect(button(page, 'Actualiser l’état du compte')).toBeEnabled()
})

test('deux renvois espacés de 60 s remplacent le code à chaque fois', async ({ page }) => {
  page = await register(page, { freeze: true })
  const resend = button(page, 'Renvoyer le code')
  for (const [index, previous] of ['000042', '123456'].entries()) {
    await page.clock.fastForward(59_000 - (index ? submissionDelay : 0))
    await page.clock.fastForward(999)
    await expect(resend).toBeDisabled()
    expect(await callsTo(page, 'renvoyer_code_cloud')).toBe(index)
    await page.clock.fastForward(1)
    await expect(resend).toBeEnabled()
    await resend.click()
    await expect(resend).toBeDisabled()
    await verifyFrozen(page, previous)
    await expect(page.getByRole('alert')).toContainText('Code incorrect')
  }
  await verifyFrozen(page, '000000')
  await expect(page.getByRole('heading', { name: 'Compte Cloud connecté' })).toBeVisible()
  expect(await callsTo(page, 'renvoyer_code_cloud')).toBe(2)
})

test('revenir à la connexion avant confirmation conserve le délai de renvoi', async ({ page }) => {
  await page.clock.install()
  page = await register(page)
  await page.clock.fastForward(30_000)
  await button(page, 'J’ai déjà un compte').click()
  await fill(page)
  await button(page, 'Se connecter').click()
  const resend = button(page, 'Renvoyer le code')
  await expect(resend).toBeDisabled({ timeout: 1500 })
  await page.clock.fastForward(31_000)
  await expect(resend).toBeEnabled()
  expect(await callsTo(page, 'renvoyer_code_cloud')).toBe(0)
  await verify(page, '000042')
  await expect(page.getByRole('heading', { name: 'Compte Cloud connecté' })).toBeVisible()
})

test('chaque adresse conserve sa propre échéance et son propre code', async ({ page }) => {
  page = await register(page, { freeze: true })
  await page.clock.fastForward(30_000)
  await button(page, 'J’ai déjà un compte').click()
  await page.getByRole('tab', { name: 'Inscription' }).click()
  await fill(page, 'autre@example.invalid')
  await button(page, 'Créer le compte').click()
  await verifyFrozen(page, '000042')
  await expect(page.getByRole('alert')).toContainText('Code incorrect')
  await page.clock.fastForward(30_000)
  await expect(button(page, 'Renvoyer le code')).toBeDisabled()
  await button(page, 'J’ai déjà un compte').click()
  await fill(page)
  await button(page, 'Se connecter').click()
  await expect(button(page, 'Renvoyer le code')).toBeEnabled({ timeout: 1500 })
  await verifyFrozen(page, '000042')
  await expect(page.getByRole('heading', { name: 'Compte Cloud connecté' })).toBeVisible()
})

test('le quota simulé refuse même le bon code puis autorise une tentative manuelle', async ({ page }) => {
  test.slow() // 32 soumissions réelles du formulaire sous horloge simulée.
  page = await register(page, { freeze: true })
  const alert = page.getByRole('alert')
  for (let attempt = 0; attempt < 30; attempt++) {
    await verifyFrozen(page, '999999')
    await expect(alert).toContainText('Code incorrect')
    expect(await callsTo(page, 'confirmer_email_cloud')).toBe(attempt + 1)
  }
  await verifyFrozen(page, '000042')
  await expect(alert).toContainText('Trop de tentatives')
  await expect(page.getByLabel('Code de confirmation')).toHaveValue('')
  await page.clock.fastForward(300_000)
  expect(await callsTo(page, 'confirmer_email_cloud')).toBe(31)
  await expect(page.getByRole('heading', { name: 'Compte Cloud connecté' })).toHaveCount(0)
  await verifyFrozen(page, '000042')
  await expect(page.getByRole('heading', { name: 'Compte Cloud connecté' })).toBeVisible()
  expect(await callsTo(page, 'confirmer_email_cloud')).toBe(32)
  expect(await callsTo(page, 'unlock')).toBe(0)
})

test('les pannes avant émission, renvoi et confirmation ne créent pas de session', async ({ page }) => {
  await page.clock.install()
  await start(page, { configured: false, offline: true })
  page = await openPortal(page)
  await page.getByRole('tab', { name: 'Inscription' }).click()
  await fill(page)
  await button(page, 'Créer le compte').click()
  await expect(page.getByRole('alert')).toHaveText('Compte inaccessible.')
  await expect(page.getByLabel('Mot de passe Cloud')).toHaveValue('')
  await expect(page.getByLabel('Code de confirmation')).toHaveCount(0)
  await desktop(page).evaluate(() => { window.offline = false })
  await fill(page)
  await button(page, 'Créer le compte').click()
  await expect(page.getByLabel('Code de confirmation')).toBeVisible()
  await page.clock.fastForward(61_000)
  await desktop(page).evaluate(() => { window.offline = true })
  await button(page, 'Renvoyer le code').click()
  await expect(page.getByRole('alert')).toHaveText('Compte inaccessible.')
  await expect(page.getByText(/nouveau code/)).toHaveCount(0)
  await verify(page, '000042')
  await expect(page.getByRole('alert')).toHaveText('Compte inaccessible.')
  await expect(page.getByLabel('Code de confirmation')).toHaveValue('')
  await page.clock.fastForward(61_000)
  expect(await callsTo(page, 'creer_compte_cloud')).toBe(2)
  expect(await callsTo(page, 'renvoyer_code_cloud')).toBe(1)
  expect(await callsTo(page, 'confirmer_email_cloud')).toBe(1)
  await desktop(page).evaluate(() => { window.offline = false })
  await verify(page, '000042')
  await expect(page.getByRole('heading', { name: 'Compte Cloud connecté' })).toBeVisible()
})

test('une panne de messagerie ne confirme pas le compte et préserve la connexion par mot de passe', async ({ page }) => {
  // Le premier envoi est accepté, mais le destinataire ne reçoit rien.
  page = await register(page, { freeze: true })
  await page.clock.fastForward(60_000)
  await desktop(page).evaluate(() => { window.mailUnavailable = true })
  const resend = button(page, 'Renvoyer le code')
  await resend.click()
  await expect(page.getByRole('alert')).toContainText('Compte inaccessible')
  await expect(page.getByText(/nouveau code/)).toHaveCount(0)
  await page.clock.fastForward(60_000)
  expect(await callsTo(page, 'renvoyer_code_cloud')).toBe(1)
  await button(page, 'J’ai déjà un compte').click()
  await fill(page)
  await button(page, 'Se connecter').click()
  await expect(page.getByLabel('Code de confirmation')).toBeVisible()
  await expect(page.getByText('Compte Cloud connecté')).toHaveCount(0)

  await desktop(page).evaluate(() => { window.mailUnavailable = false })
  await resend.click()
  await verifyFrozen(page, '123456')
  await button(page, 'Se déconnecter sur cet appareil').click()
  await desktop(page).evaluate(() => { window.mailUnavailable = true })
  await fill(page)
  await button(page, 'Se connecter').click()
  await expect(page.getByText('Compte Cloud connecté')).toBeVisible()
  expect(await callsTo(page, 'renvoyer_code_cloud')).toBe(2)
  expect(await callsTo(page, 'unlock')).toBe(0)
})

test('une session expirée pendant la consultation impose la reconnexion et laisse le coffre accessible hors ligne', async ({ page }) => {
  await page.clock.install()
  await start(page, { initial: 'connecte_persistant' })
  await unlock(page)
  page = await openPortal(page)
  await expect(page.getByText('Compte Cloud connecté')).toBeVisible()
  await desktop(page).evaluate(() => window.expireCloudSession())
  // Laisser fonctionner le contrôle de veille du coffre pendant la consultation.
  await page.clock.runFor(31_000)
  await expect(page.getByText('Session expirée. Reconnectez-vous.')).toBeVisible()
  await expect(page.getByLabel('Mot de passe Cloud')).toHaveValue('')
  await expect(button(page, 'Se déconnecter sur cet appareil')).toHaveCount(0)
  expect(await callsTo(page, 'connecter_cloud')).toBe(0)
  expect(await callsTo(page, 'unlock')).toBe(1)
  await desktop(page).evaluate(() => { window.offline = true })
  await button(page, 'Revenir à Clave').click()
  await expect(page.getByText('Vous pouvez fermer cet onglet.')).toBeVisible()
  page = desktop(page)
  await expect(page.getByRole('tabpanel')).toContainText('Session Cloud expirée')
  await expect(page.getByText('compte@example.invalid')).toHaveCount(0)
  await button(page, 'Verrouiller').click()
  await unlock(page)
})

test('après déconnexion, le code consommé est refusé et le mot de passe reconnecte', async ({ page }) => {
  page = await register(page)
  const instructions = page.getByText(/Si votre adresse reste à confirmer/)
  await expect(instructions).toContainText('compte@example.invalid')
  const firstMessage = await instructions.innerText()
  await verify(page, '000042')
  await button(page, 'Se déconnecter sur cet appareil').click()
  // Réponse générique à une nouvelle inscription sur une adresse déjà confirmée.
  await page.getByRole('tab', { name: 'Inscription' }).click()
  await fill(page)
  await button(page, 'Créer le compte').click()
  await expect(instructions).toHaveText(firstMessage)
  await expect(instructions).toContainText('J’ai déjà un compte')
  await expect(instructions).not.toContainText('message envoyé')
  await verify(page, '000042')
  await expect(page.getByRole('alert')).toContainText('déjà utilisé')
  await button(page, 'J’ai déjà un compte').click()
  await fill(page)
  await button(page, 'Se connecter').click()
  await expect(page.getByRole('heading', { name: 'Compte Cloud connecté' })).toBeVisible()
  expect(await callsTo(page, 'memoriser_session_cloud')).toBe(0)
  expect(await callsTo(page, 'unlock')).toBe(0)
})

test('la connexion et la déconnexion Cloud ne créent pas de coffre local', async ({ page }) => {
  await start(page, { configured: false })
  await page.locator('#master-password').fill('maitre-local')
  page = await openPortal(page)
  await expect(page.locator('#master-password')).toHaveCount(0)
  await expect(desktop(page).locator('#master-password')).toHaveValue('')
  await expect(page.getByLabel('Mot de passe Cloud')).toHaveValue('')
  await fill(page)
  await button(page, 'Se connecter').click()
  await expect(desktop(page).locator('#master-password')).toHaveValue('')
  await expect(button(desktop(page), 'Compte Cloud')).toHaveCount(0)
  await button(page, 'Se déconnecter sur cet appareil').click()
  await expect(page.getByLabel('Mot de passe Cloud')).toHaveValue('')
  const calls = await desktop(page).evaluate(() => window.calls)
  expect(calls.find(c => c.command === 'connecter_cloud').fields.sort()).toEqual(['email', 'motDePasseCloud'])
  expect(calls.some(c => c.leaked || ['charger', 'unlock', 'setup_master_password'].includes(c.command))).toBe(false)
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain('compte-fictif')
})

test('le verrouillage du coffre ne termine pas la session Cloud', async ({ page }) => {
  await start(page)
  await unlock(page)
  page = await openPortal(page)
  await fill(page)
  await button(page, 'Se connecter').click()
  await button(page, 'Revenir à Clave').click()
  await expect(page.getByText('Vous pouvez fermer cet onglet.')).toBeVisible()
  page = desktop(page)
  await button(page, 'Verrouiller').click()
  await expect(page.locator('#master-password')).toBeVisible()
  await expect(button(page, 'Compte Cloud')).toHaveCount(0)
  await expect(page.locator('.cloud-account')).toHaveCount(0)
  expect(await desktop(page).evaluate(() => window.calls.some(c => c.command === 'deconnecter_cloud'))).toBe(false)
})

test('une panne Cloud ne bloque pas le déverrouillage local', async ({ page }) => {
  await start(page, { offline: true })
  await unlock(page)
  page = await openPortal(page)
  await fill(page)
  await button(page, 'Se connecter').click()
  await expect(page.getByRole('alert')).toHaveText('Compte inaccessible.')
  await expect(page.getByLabel('Mot de passe Cloud')).toHaveValue('')
  await button(page, 'Revenir à Clave').click()
  await expect(page.getByText('Vous pouvez fermer cet onglet.')).toBeVisible()
  page = desktop(page)
  await button(page, 'Verrouiller').click()
  await unlock(page)
  expect(await page.evaluate(() => window.calls.filter(c => c.leaked).map(c => c.command))).toEqual(['unlock', 'unlock'])
})

test('aucune saisie Cloud sans configuration publique', async ({ page }) => {
  await start(page, { enabled: false })
  await expect(button(page, 'Compte Cloud')).toHaveCount(0)
  await unlock(page)
  await page.locator('#cloud-account').click()
  await page.getByRole('tab', { name: 'Compte' }).click()
  await expect(page.getByRole('tabpanel')).toContainText('n’est pas configurée')
  await expect(page.getByRole('tabpanel').locator('input, button')).toHaveCount(0)
  expect(await callsTo(page, 'ouvrir_portail_cloud')).toBe(0)
  await button(page, 'Retour au coffre').click()
  await expect(page.getByTestId('vault-workspace')).toBeVisible()
})

for (const dark of [true, false]) {
  test(`la connexion est mémorisée sans action supplémentaire, thème ${dark ? 'sombre' : 'clair'}`, async ({ page }) => {
    await start(page, { dark })
    await unlock(page)
    page = await openPortal(page)
    await fill(page)
    await button(page, 'Se connecter').click()
    await expect(page.getByText(/renouvelée au démarrage/)).toBeVisible()
    await expect(button(page, 'Rester connecté sur cet appareil')).toHaveCount(0)
    expect(await callsTo(page, 'memoriser_session_cloud')).toBe(0)
    expect(await callsTo(page, 'connecter_cloud')).toBe(1)
    await button(page, 'Revenir à Clave').click()
    await expect(page.getByText('Vous pouvez fermer cet onglet.')).toBeVisible()
    page = desktop(page)
    await button(page, 'Verrouiller').click()
    await expect(page.locator('#master-password')).toHaveValue('')
    await unlock(page)
    page = await openPortal(page)
    await button(page, 'Se déconnecter sur cet appareil').click()
    await expect(page.getByLabel('Mot de passe Cloud')).toHaveValue('')
  })
}

test('un échec du trousseau laisse une session temporaire', async ({ page }) => {
  await start(page, { available: false })
  await unlock(page)
  await desktop(page).evaluate(() => { window.syncStatus = 'actif' })
  page = await openPortal(page)
  await fill(page)
  await button(page, 'Se connecter').click()
  await expect(page.getByRole('heading', { name: 'Session temporaire' })).toBeVisible()
  await expect(button(page, 'Rester connecté sur cet appareil')).toHaveCount(0)
  await button(page, 'Revenir à Clave').click()
  await expect(page.getByText('Vous pouvez fermer cet onglet.')).toBeVisible()
  page = desktop(page)
  await button(page, 'Verrouiller').click()
  await expect(page.locator('#master-password')).toHaveValue('')
})

test('la déconnexion signale son avancement et laisse se reconnecter si le nettoyage est différé', async ({ page }) => {
  await start(page, { initial: 'effacement_incomplet' })
  await unlock(page)
  await desktop(page).evaluate(() => {
    window.delayLogout = true
    window.logoutStatus = 'deconnecte_nettoyage_en_attente'
  })
  page = await openPortal(page)
  await button(page, 'Se déconnecter sur cet appareil').click()
  await expect(button(page, 'Déconnexion…')).toBeDisabled()
  await desktop(page).evaluate(() => window.finishLogout())
  await expect(page.getByRole('heading', { name: 'Se connecter' })).toBeVisible()
  await expect(page.getByRole('alert')).toContainText('Déconnexion effectuée sur cet appareil')
  await desktop(page).evaluate(() => { window.delayLogout = false })
  await button(page, 'Réessayer le nettoyage').click()
  await expect(page.getByText(/Nettoyage toujours impossible/)).toBeVisible()
  await desktop(page).evaluate(() => { window.logoutStatus = 'deconnecte' })
  await button(page, 'Réessayer le nettoyage').click()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByLabel('Mot de passe Cloud')).toHaveValue('')
  expect(await callsTo(page, 'deconnecter_cloud')).toBe(3)
})

test('un refus de désactiver la reprise affiche une erreur et permet de réessayer la déconnexion', async ({ page }) => {
  await start(page, { initial: 'effacement_incomplet', dark: false })
  await unlock(page)
  await desktop(page).evaluate(() => { window.logoutStatus = 'effacement_incomplet' })
  page = await openPortal(page)
  const logout = button(page, 'Se déconnecter sur cet appareil')
  await logout.click()
  await expect(page.getByRole('alert')).toContainText('La reprise automatique reste possible')
  await expect(page.getByLabel('Mot de passe Cloud')).toHaveCount(0)
  await desktop(page).evaluate(() => { window.logoutStatus = 'deconnecte_localement' })
  await logout.click()
  await expect(page.getByRole('alert')).toContainText('La révocation sur le serveur')
  await expect(page.getByLabel('Mot de passe Cloud')).toHaveValue('')
})

test('une session temporaire avec nettoyage en attente peut associer le Mac puis se déconnecter', async ({ page }) => {
  await start(page, { initial: 'connecte_nettoyage_en_attente' })
  await desktop(page).evaluate(reply => {
    window.syncStatus = 'pret'
    window.outcomes = [{ etat: 'trousseau_mac', disponible: true }, reply]
  }, complete)
  await expect(button(page, 'Compte Cloud')).toHaveCount(0)
  await unlock(page)
  await button(page, 'Utiliser le trousseau de session').click()
  await expect(button(page, 'Synchronisation, À jour')).toBeVisible()
  page = await openPortal(page)
  await button(page, 'Se déconnecter sur cet appareil').click()
  await expect(page.getByText('Compte déconnecté sur cet appareil.')).toBeVisible()
  await button(page, 'Revenir à Clave').click()
  await expect(page.getByText('Vous pouvez fermer cet onglet.')).toBeVisible()
  page = desktop(page)
  await button(page, 'Retour au coffre').click()
  await expect(page.getByTestId('vault-workspace')).toBeVisible()
  await expect(page.getByRole('button', { name: /^Synchronisation,/ })).toHaveCount(0)
  expect(await desktop(page).evaluate(() => window.operations)).toEqual(['connecter', 'connecter_avec_trousseau'])
})

for (const [initial, title] of [
  ['connecte_persistant', 'Compte Cloud connecté'],
  ['en_attente', 'Connexion en attente'],
  ['reprise_bloquee', 'Reprise impossible'],
  ['effacement_incomplet', 'Suppression à vérifier'],
]) {
  test(`la reprise ${initial} garde le compte masqué jusqu’au déverrouillage`, async ({ page }) => {
    await start(page, { initial })
    await expect(button(page, 'Compte Cloud')).toHaveCount(0)
    await unlock(page)
    await expect(page.locator('#cloud-account')).toContainText(initial.startsWith('connecte') ? 'Compte connecté' : 'Compte à vérifier')
    page = await openPortal(page)
    await expect(page.getByRole('heading', { name: title })).toBeVisible()
    await button(page, 'Se déconnecter sur cet appareil').click()
    await expect(page.getByLabel('Mot de passe Cloud')).toHaveValue('')
    await expect(desktop(page).getByText('Aucun compte connecté')).toBeVisible()
    await button(desktop(page), 'Retour au coffre').click()
    await expect(desktop(page).locator('#cloud-account')).toContainText('Mode local')
  })
}
