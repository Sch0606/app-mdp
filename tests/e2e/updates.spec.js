import { expect, test } from '@playwright/test'
import { demoVault } from '../../src/dev/demoVault.js'

async function openApp(page, { locked = false, offline = false, initialVersion = '0.4.1' } = {}) {
  const bridge = (createVault, { locked, offline, initialVersion }) => {
    const version = sessionStorage.getItem('test-version') || initialVersion
    const auth = { configured: true, unlocked: !locked, recovery_configured: true }
    window.checks = 0
    window.installs = 0
    window.restarts = 0
    window.__TAURI__ = {
      app: { getVersion: async () => version },
      core: { invoke: createVault(async (command, args) => {
        if (command === 'auth_status') return auth
        if (command === 'unlock') return { ...auth, unlocked: true }
        if (command === 'charger') return { Perso: [] }
        if (command === 'biometrie_status') return { isAvailable: false, isEnabled: false }
        if (command === 'plugin:opener|open_url') window.openedUrl = args.url
      }) },
    }
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      invoke: async (command) => {
        if (command === 'plugin:updater|check') {
          window.checks++
          if (offline || version !== '0.4.1') throw new Error('network offline')
          return {
            rid: 42, currentVersion: version, version: '0.5.0',
            body: '## Recherche\n- Retrouvez vos **favoris** plus vite.\n- <img src=x> reste du texte.',
          }
        }
        if (command === 'plugin:updater|download_and_install') {
          window.installs++
          if (window.failInstall) throw new Error('network offline')
          if (window.holdInstall) await new Promise(resolve => { window.finishInstall = resolve })
        }
        if (command === 'plugin:process|restart') {
          window.restarts++
          if (window.failRestart) throw new Error('restart failed')
          sessionStorage.setItem('test-version', '0.5.0')
        }
      },
    }
  }
  await page.addInitScript({ content: `;(${bridge.toString()})(${demoVault.toString()}, ${JSON.stringify({ locked, offline, initialVersion })})` })
  await page.goto('/')
}

test('propose la mise à jour après déverrouillage et permet de la reporter', async ({ page }) => {
  await openApp(page, { locked: true })
  await page.getByLabel('Mot de passe maître').fill('Exemple-123!')
  expect(await page.evaluate(() => window.checks)).toBe(0)
  await page.getByRole('button', { name: 'Déverrouiller', exact: true }).click()
  const offer = page.getByRole('region', { name: 'Mise à jour disponible' })
  await expect(offer).toContainText('Clave 0.5.0')
  await page.locator('#new-access').click()
  await expect(offer).toBeHidden()
  await page.locator('#close-entry-drawer').click()
  await offer.getByRole('button', { name: 'Plus tard' }).click()
  await expect(offer).toBeHidden()
  expect(await page.evaluate(() => [window.checks, window.installs])).toEqual([1, 0])
  await page.locator('#settings-button').click()
  await page.getByRole('button', { name: 'À propos' }).click()
  await expect(page.locator('#install-update')).toBeEnabled()
  await page.locator('#close-settings').click()
  await expect(page.getByTestId('vault-workspace')).toBeVisible()
  await expect(offer).toBeHidden()
})

test('installe une seule fois puis affiche les nouveautés hors ligne au redémarrage', async ({ page }) => {
  await openApp(page)
  await page.evaluate(() => { window.holdInstall = true })
  await page.getByRole('button', { name: 'Installer puis redémarrer' }).click()
  await expect(page.getByRole('button', { name: 'Installation…' })).toBeDisabled()
  await page.evaluate(() => window.finishInstall())
  await expect.poll(() => page.evaluate(() => [window.installs, window.restarts])).toEqual([1, 1])
  await page.reload()
  const news = page.getByRole('region', { name: 'Nouveautés de Clave' })
  await expect(news).toContainText('Versions 0.4.2 à 0.5.0')
  await expect(news).toContainText('Retrouvez vos favoris plus vite.')
  await expect(news.locator('img')).toHaveCount(0)
  await expect(news).toContainText('<img src=x> reste du texte.')
  await news.getByRole('button', { name: 'Fermer les nouveautés' }).click()
  await page.reload()
  await expect(page.getByTestId('vault-workspace')).toBeVisible()
  await expect(news).toBeHidden()
  await page.locator('#settings-button').click()
  await page.getByRole('button', { name: 'À propos' }).click()
  await page.getByText('Nouveautés de Clave 0.5.0').click()
  await expect(page.getByRole('region', { name: 'Notes de version' })).toContainText('Retrouvez vos favoris plus vite.')
})

for (const dark of [true, false]) {
  test(`depuis la 0.4.1 sans historique, affiche la 0.4.3 et la 0.4.2 hors ligne en thème ${dark ? 'sombre' : 'clair'}`, async ({ page }) => {
    await page.addInitScript(value => localStorage.setItem('clave-dark-mode', String(value)), dark)
    await openApp(page, { initialVersion: '0.4.3', offline: true, locked: true })
    const news = page.getByRole('region', { name: 'Nouveautés de Clave' })
    const unlock = async () => {
      await page.getByLabel('Mot de passe maître').fill('Exemple-123!')
      await page.getByRole('button', { name: 'Déverrouiller', exact: true }).click()
      await expect(page.getByTestId('vault-workspace')).toBeVisible()
    }
    await expect(page.getByLabel('Mot de passe maître')).toBeVisible()
    await expect(news).toBeHidden()
    await unlock()
    await expect(page.locator('html')).toHaveAttribute('data-theme', dark ? 'dark' : 'light')
    await expect(news).toContainText('Versions 0.4.2 à 0.4.3')
    await expect(news.getByRole('heading', { level: 3 })).toHaveText(['Version 0.4.3', 'Version 0.4.2'])
    await expect(news.getByRole('heading', { name: 'Version 0.4.2' })).toBeInViewport()
    await expect(news).toContainText('codes 2FA')
    await expect(news).toContainText('réunir deux coffres')
    await news.getByRole('button', { name: 'Fermer les nouveautés' }).click()
    await page.reload()
    await unlock()
    await expect.poll(() => page.evaluate(() => window.checks)).toBe(1)
    await expect(news).toBeHidden()
    await page.locator('#settings-button').click()
    await page.getByRole('button', { name: 'À propos' }).click()
    await page.getByText('Nouveautés de Clave 0.4.3').click()
    await expect(page.getByText('Nouveautés de Clave 0.4.2')).toHaveCount(0)
    const notes = page.getByRole('region', { name: 'Notes de version' })
    await expect(notes).toContainText('codes 2FA')
    await expect(notes).not.toContainText('réunir deux coffres')
  })
}

test('depuis la 0.4.2 déjà lue, seule la 0.4.3 est annoncée', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('clave-last-version', '0.4.2'))
  await openApp(page, { initialVersion: '0.4.3', offline: true })
  const news = page.getByRole('region', { name: 'Nouveautés de Clave' })
  await expect(news).toContainText('Version 0.4.3 installée')
  await expect(news).toContainText('codes 2FA')
  await expect(news).not.toContainText('réunir deux coffres')
  await expect(news).not.toContainText('0.4.2')
})

test('la mise à jour suivante ne répète pas la notification précédente, même laissée ouverte', async ({ page }) => {
  await openApp(page, { initialVersion: '0.4.3', offline: true })
  const news = page.getByRole('region', { name: 'Nouveautés de Clave' })
  await expect(news).toContainText('Versions 0.4.2 à 0.4.3')
  await page.evaluate(() => {
    sessionStorage.setItem('test-version', '0.4.4')
    localStorage.setItem('clave-update-notes', JSON.stringify({ version: '0.4.4', notes: 'Nouveau filtre' }))
  })
  await page.reload()
  await expect(news).toContainText('Version 0.4.4 installée')
  const notes = news.getByRole('region', { name: 'Notes de version' })
  await expect(notes).toBeVisible()
  await expect(notes).not.toContainText('codes 2FA')
  await expect(notes).not.toContainText('réunir deux coffres')
})

test('un échec de redémarrage ne relance pas le téléchargement', async ({ page }) => {
  await openApp(page)
  await page.evaluate(() => { window.failInstall = true })
  const install = page.getByRole('button', { name: 'Installer puis redémarrer' })
  await install.click()
  await expect(page.getByRole('alert')).toContainText('Installation impossible')
  expect(await page.evaluate(() => window.restarts)).toBe(0)
  await page.evaluate(() => { window.failInstall = false; window.failRestart = true })
  await install.click()
  await expect(page.getByRole('alert')).toContainText('Fermez puis rouvrez Clave')
  await page.evaluate(() => { window.failRestart = false })
  await page.getByRole('button', { name: 'Redémarrer Clave' }).click()
  await expect.poll(() => page.evaluate(() => [window.installs, window.restarts])).toEqual([2, 2])
})

test('reste silencieux hors ligne et propose les notes officielles après une mise à jour externe', async ({ page }) => {
  await openApp(page, { offline: true })
  await expect.poll(() => page.evaluate(() => window.checks)).toBe(1)
  await expect(page.locator('#toast')).toBeEmpty()
  await expect(page.getByRole('heading', { name: 'Nouveautés de Clave' })).toBeHidden()
  await page.evaluate(() => sessionStorage.setItem('test-version', '0.5.1'))
  await page.reload()
  await page.getByRole('button', { name: 'Voir les notes sur GitHub' }).click()
  expect(await page.evaluate(() => window.openedUrl)).toBe('https://github.com/Sch0606/app-mdp/releases/tag/v0.5.1')
})

test('annonce une version publiée pendant que Clave est ouvert, même après un manifeste absent', async ({ page }) => {
  await page.clock.install()
  await openApp(page, { initialVersion: '0.4.5' })
  await page.evaluate(() => {
    const invoke = window.__TAURI_INTERNALS__.invoke
    window.checks = 0
    window.published = 'none'
    window.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command !== 'plugin:updater|check') return invoke(command, args)
      window.checks++
      if (window.published === 'none') return null
      if (window.published === 'building') throw new Error('Could not fetch a valid release JSON from the remote')
      return { rid: 43, currentVersion: '0.4.5', version: '0.4.6', body: '' }
    }
  })
  await page.getByRole('button', { name: 'Fermer les nouveautés' }).click()
  const offer = page.getByRole('region', { name: 'Mise à jour disponible' })
  const checks = () => page.evaluate(() => window.checks)
  // Un saut d’horloge passe pour une mise en veille : Clave verrouille le coffre.
  const advance = async (duration) => {
    await page.clock.fastForward(duration)
    await page.getByLabel('Mot de passe maître').fill('Exemple-123!')
    await page.getByRole('button', { name: 'Déverrouiller', exact: true }).click()
    await expect(page.getByTestId('vault-workspace')).toBeVisible()
  }
  // La recherche d’ouverture a échoué : nouvel essai au bout de 5 minutes.
  await advance('05:01')
  await expect.poll(checks).toBe(1)
  await page.evaluate(() => { window.published = 'building' })
  await advance('30:01')
  await expect.poll(checks).toBe(2)
  await expect(offer).toBeHidden()
  await page.evaluate(() => { window.published = 'ready' })
  await advance('05:01')
  await expect(offer).toContainText('Clave 0.4.6')
})
