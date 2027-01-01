import { demoVault } from '../../src/dev/demoVault.js'
import { test, expect } from '@playwright/test'

test.beforeEach(async ({ page }) => {
  const installBridge = (createVault) => {
    // Ces scénarios décrivent le thème clair ; le thème sombre est le défaut de l’app.
    if (localStorage.getItem('clave-dark-mode') === null) localStorage.setItem('clave-dark-mode', 'false')
    let vault = {
      Perso: [{ plateforme: 'Google', email: 'lea@example.fr', mdp: 'Secret-123!', site: 'https://google.com', notes: 'Note réservée', totp_secret: 'JBSWY3DPEHPK3PXP', favorite: false, updated_at: 2_000_000 }],
      Travail: [],
    }
    const history = [
      { categorie: 'Perso', action: 'modified', entry: { ...vault.Perso[0], plateforme: 'Google ancien' }, timestamp: 1_900_000, entry_index: 0 },
      { categorie: 'Perso', action: 'modified', entry: { ...vault.Perso[0], plateforme: 'Google recent' }, timestamp: 1_990_000, entry_index: 0 },
    ]
    const trash = [{ categorie: 'Perso', entry: { ...vault.Perso[0], plateforme: 'Compte supprimé' }, timestamp: 1_950_000 }]
    let autofill = { enabled: false, running: true, port: 32191, token: 'pairing-token-initial', desktopEnabled: false, desktopSupported: true, desktopNeedsPermission: false, desktopPlatform: 'linux' }
    window.__setAutofill = (values) => { autofill = { ...autofill, ...values } }
    const eventListeners = new Map()
    window.__systemLock = () => {
      for (const listener of eventListeners.get('system-locked') || []) listener({ payload: 'veille' })
    }
    window.__calls = []
    window.open = (url) => { window.__opened = url }
    window.__saveExternalCredential = () => {
      vault.Perso.push({
        plateforme: 'Epic Games',
        email: 'joueur@example.fr',
        mdp: 'Secret-Epic-123!',
        site: 'https://www.epicgames.com',
        notes: '',
        totp_secret: '',
        favorite: false,
        updated_at: 2_100_000,
      })
      for (const listener of eventListeners.get('vault-changed') || []) {
        listener({ event: 'vault-changed', payload: null })
      }
    }

    const invoke = async (command, args = {}) => {
      window.__calls.push({ command, args })
      if (command === 'analyser_coffre' && window.__analysisError) throw new Error('Test indisponible')
      if (command === 'signaler_activite') return undefined
      if (command === 'auth_status') return { configured: true, unlocked: true }
      if (command === 'plugin:updater|check') {
        if (window.__updaterError) throw new Error(window.__updaterError)
        return window.__updaterMetadata || null
      }
      if (command === 'plugin:updater|download_and_install') return undefined
      if (command === 'biometrie_status') return { isAvailable: false, isEnabled: false, biometryType: 'None', error: null }
      if (command === 'charger' && window.__manyCodes) {
        return { Perso: Array.from({ length: 40 }, (_, i) => ({ ...vault.Perso[0], plateforme: `Compte ${i}` })) }
      }
      if (command === 'charger') return structuredClone(vault)
      if (command === 'autofill_status') return structuredClone(autofill)
      if (command === 'set_autofill_enabled') {
        autofill = { ...autofill, enabled: args.enabled }
        return structuredClone(autofill)
      }
      if (command === 'set_desktop_autofill_enabled') {
        autofill = { ...autofill, desktopEnabled: args.enabled }
        return structuredClone(autofill)
      }
      if (command === 'rotate_autofill_token') {
        autofill = { ...autofill, token: 'pairing-token-rotated' }
        return structuredClone(autofill)
      }
      if (command === 'charger_historique') {
        if (window.__historyDelay) await new Promise((resolve) => setTimeout(resolve, window.__historyDelay))
        return structuredClone(history)
      }
      if (command === 'charger_corbeille') {
        if (window.__trashDelay) await new Promise((resolve) => setTimeout(resolve, window.__trashDelay))
        return structuredClone(trash)
      }
      if (command === 'ajouter' && args.plateforme === 'Operation lente') {
        await new Promise((resolve) => setTimeout(resolve, 350))
        return undefined
      }
      if (command === 'ajouter') {
        vault[args.categorie].push({ plateforme: args.plateforme, email: args.email, mdp: args.mdp, site: args.site, notes: args.notes, totp_secret: args.totpSecret, icon_url: args.iconUrl, updated_at: 2_000_000 })
        return undefined
      }
      if (command === 'restaurer_historique' || command === 'restaurer_corbeille') return structuredClone(vault)
      if (command === 'generer_totp' && window.__codeUnavailable) throw new Error('Lecture indisponible')
      if (command === 'generer_totp' && window.__manyCodes) {
        return { code: String(100000 + args.cible.index), expires_at: Math.floor(Date.now() / 1000) + 30 }
      }
      if (command === 'generer_totp') return { code: '123456', remaining: 22 }
      if (command === 'domaines_2fa') return ['github.com', 'google.com']
      if (command === 'resoudre_icone_site') {
        if (args.site?.includes('aternos.org')) return { iconUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=', source: 'favicon', fallbackLabel: 'AT' }
        return { iconUrl: 'https://google.com/favicon.ico', source: 'favicon', fallbackLabel: 'GO' }
      }
      if (command === 'renommer_categorie') {
        vault[args.nouveauNom] = vault[args.ancienNom]
        delete vault[args.ancienNom]
        return undefined
      }
      if (command === 'supprimer_categorie') {
        delete vault[args.categorie]
        return structuredClone(vault)
      }
      if (command === 'exporter') return '{"version":3}'
      if (command === 'previsualiser_import') {
        if (window.__emptyImport) return []
        return [{ plateforme: 'Compte importé', email: 'import@example.fr', mdp: 'Import-Secret-123!', site: 'https://example.com', notes: '', totp_secret: '', icon_url: '' }]
      }
      if (command === 'importer_selection') {
        vault['Import navigateur'] = structuredClone(args.entries)
        return structuredClone(vault)
      }
      return undefined
    }

    window.__TAURI__ = {
      core: { invoke: createVault(invoke) },
      clipboardManager: {
        writeText: async (value) => { window.__copied = value },
        readText: async () => window.__copied || '',
        clear: async () => { window.__copied = '' },
      },
      updater: { check: async () => null },
      process: { relaunch: async () => {} },
      app: { getVersion: async () => '0.3.0' },
      event: {
        listen: async (eventName, handler) => {
          const listeners = eventListeners.get(eventName) || []
          listeners.push(handler)
          eventListeners.set(eventName, listeners)
          return () => eventListeners.set(eventName, listeners.filter((listener) => listener !== handler))
        },
      },
    }
    window.__TAURI_INTERNALS__ = {
      invoke: async (command, args = {}) => {
        window.__calls.push({ command, args })
        if (command === 'plugin:updater|check') {
          if (window.__updaterError) throw new Error(window.__updaterError)
          return window.__updaterMetadata || null
        }
        if (command === 'plugin:updater|download_and_install') return undefined
        return invoke(command, args)
      },
      transformCallback: () => 1,
    }
  }
  // Le pont et sa dépendance doivent être disponibles dans le même script,
  // quel que soit l’ordre des scripts d’initialisation de la page.
  await page.addInitScript({ content: `;(${installBridge.toString()})(${demoVault.toString()})` })
  await page.goto('/')
  await expect(page.getByTestId('vault-workspace')).toBeVisible()
})

test('charge et restaure l historique et la poubelle', async ({ page }) => {
  await page.getByRole('tab', { name: 'Historique' }).click()
  await expect(page.locator('.activity-row').first()).toContainText('Google recent')
  await page.getByRole('button', { name: 'Restaurer la version' }).first().click()

  await page.getByRole('tab', { name: 'Corbeille' }).click()
  await expect(page.locator('.activity-row')).toContainText('Compte supprimé')
  await page.getByRole('button', { name: 'Restaurer l’accès' }).click()

  const commands = await page.evaluate(() => window.__calls.map((call) => call.command))
  expect(commands).toContain('restaurer_historique')
  expect(commands).toContain('restaurer_corbeille')
  const restoreCall = await page.evaluate(() => window.__calls.find((call) => call.command === 'restaurer_historique'))
  expect(restoreCall.args.index).toBe(1)
})

test('actualise le coffre après un enregistrement depuis le navigateur', async ({ page }) => {
  await page.evaluate(() => window.__saveExternalCredential())

  await expect(page.getByText('Epic Games', { exact: true })).toBeVisible()
  const logo = page.getByRole('article').filter({ hasText: 'Epic Games' }).locator('img.entry-avatar-image')
  await expect.poll(() => logo.evaluate(img => img.naturalWidth)).toBeGreaterThan(0)
  await expect(page.getByText('Accès enregistré depuis le navigateur.')).toBeVisible()
})

test('active les suggestions de bureau et appaire l’extension séparément', async ({ page }) => {
  await page.locator('#settings-button').click()
  await page.getByRole('button', { name: 'Remplissage' }).click()

  await expect(page.getByText('Prêt', { exact: true })).toBeVisible()
  await expect(page.getByText(/Clave vérifie d’abord votre identité : avec votre mot de passe maître\./)).toBeVisible()
  await page.locator('#toggle-autofill').check()
  const status = await page.evaluate(() => window.__TAURI__.core.invoke('autofill_status'))
  expect(status).not.toHaveProperty('token')
  expect(status.tokenPreview).toContain('••••')
  await page.locator('#copy-autofill-token').click()
  await expect.poll(() => page.evaluate(() => window.__copied)).toBe('pairing-token-initial')
  await page.locator('#rotate-autofill-token').click()
  await expect(page.getByText('BETA', { exact: true })).toBeVisible()
  await expect(page.getByText(/Sous Wayland, les suggestions s’affichent au centre/)).toBeVisible()
  await page.locator('#toggle-desktop-autofill').check()
  await expect(page.locator('#toggle-desktop-autofill')).toBeChecked()
  await expect(page.getByRole('article', { name: /Applications de bureau/ }).getByRole('status')).toHaveText('Activé')
  await page.locator('#toggle-desktop-autofill').uncheck()
  await expect(page.locator('#toggle-autofill')).toBeChecked()

  expect(await page.evaluate(() => window.__calls.some(c => c.command === 'copier_code_liaison'))).toBe(true)
  const calls = await page.evaluate(() => window.__calls.filter((call) => call.command.startsWith('autofill') || call.command.includes('autofill')))
  expect(calls.map((call) => call.command)).toEqual(expect.arrayContaining([
    'autofill_status',
    'set_autofill_enabled',
    'rotate_autofill_token',
    'set_desktop_autofill_enabled',
  ]))
})

test('vérifie l’autorisation macOS même quand le service du navigateur est indisponible', async ({ page }) => {
  await page.evaluate(() => window.__setAutofill({ running: false, desktopPlatform: 'macos', desktopEnabled: true, desktopNeedsPermission: true }))
  await page.locator('#settings-button').click()
  await page.getByRole('button', { name: 'Remplissage' }).click()
  const desktop = page.getByRole('article', { name: /Applications de bureau/ })
  await expect(desktop.getByRole('status')).toHaveText('Autorisation requise')
  await expect(desktop.getByText(/Option \(⌥\)/)).toHaveCount(0)
  await expect(page.locator('#toggle-autofill')).toBeDisabled()
  await expect(page.locator('#toggle-desktop-autofill')).toBeEnabled()
  await page.evaluate(() => window.__setAutofill({ desktopNeedsPermission: false }))
  await page.getByRole('button', { name: 'Vérifier l’autorisation' }).click()
  await expect(desktop.getByRole('status')).toHaveText('Activé')
  await expect(page.getByRole('button', { name: 'Vérifier l’autorisation' })).toHaveCount(0)
  await expect(desktop.getByText(/Option \(⌥\).*« Identifiant » ou « Mot de passe »/)).toBeVisible()
})

test('relit silencieusement le droit macOS au retour des réglages, y compris après révocation', async ({ page }) => {
  await page.evaluate(() => window.__setAutofill({ desktopPlatform: 'macos', desktopEnabled: true, desktopNeedsPermission: true }))
  await page.locator('#settings-button').click()
  await page.getByRole('button', { name: 'Remplissage' }).click()
  const desktop = page.getByRole('article', { name: /Applications de bureau/ })
  await expect(desktop.getByRole('status')).toHaveText('Autorisation requise')
  for (const missing of [false, true, false]) {
    await page.evaluate(desktopNeedsPermission => {
      window.__setAutofill({ desktopNeedsPermission })
      window.dispatchEvent(new Event('focus'))
    }, missing)
    await expect(desktop.getByRole('status')).toHaveText(missing ? 'Autorisation requise' : 'Activé')
  }
  await expect(desktop.getByRole('button', { name: 'Vérifier l’autorisation' })).toHaveCount(0)
  await expect(page.locator('#toast')).toBeEmpty()
  expect(await page.evaluate(() => window.__calls.filter(c => c.command === 'set_desktop_autofill_enabled'))).toHaveLength(0)
})

test('garde chaque activite dans le bon onglet pendant une navigation rapide', async ({ page }) => {
  await page.evaluate(() => {
    window.__historyDelay = 300
    window.__trashDelay = 20
  })

  await page.getByRole('tab', { name: 'Historique' }).click()
  await page.getByRole('tab', { name: 'Corbeille' }).click()

  await expect(page.locator('.activity-row')).toContainText('Compte supprimé')
  await page.waitForTimeout(350)
  await expect(page.getByRole('tab', { name: 'Corbeille' })).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('.activity-row')).toContainText('Compte supprimé')
  await expect(page.locator('.activity-row')).not.toContainText('Google ancien')
})

test('le passage d’Accès à Corbeille conserve la largeur de l’indicateur et attend les résultats', async ({ page }) => {
  const trash = page.getByRole('tab', { name: 'Corbeille' })
  await page.evaluate(() => {
    const core = window.__TAURI__.core
    const invoke = core.invoke
    core.invoke = async (command, args) => {
      if (command === 'charger_corbeille') await new Promise(resolve => { window.finishTrash = resolve })
      return invoke(command, args)
    }
    const thumb = document.querySelector('.vault-tabs .rubber-segment__thumb')
    window.widths = []
    window.measureTab = () => {
      // Près du bord, le navigateur peut écrire une distance en notation scientifique.
      const [, right, , left = right] = thumb.style.clipPath.slice(6).split(' round')[0].split(/\s+/).map(parseFloat)
      const rect = thumb.getBoundingClientRect()
      window.widths.push(rect.width - left - right)
      return rect.left + left
    }
    new MutationObserver(window.measureTab).observe(thumb, { attributes: true, attributeFilter: ['style'] })
  })
  await trash.click()
  await page.waitForFunction(() => !!window.finishTrash)
  await expect(page.getByText('Corbeille vide')).toHaveCount(0)
  await trash.click()
  await page.evaluate(() => window.finishTrash())
  await expect(page.locator('.activity-row')).toContainText('Compte supprimé')
  const target = await trash.boundingBox()
  await expect.poll(() => page.evaluate(() => window.measureTab())).toBeCloseTo(target.x, 0)
  const widths = await page.evaluate(() => window.widths)
  expect(Math.max(...widths)).toBeLessThan(target.width + 2)
  expect(Math.min(...widths)).toBeGreaterThan(target.width - 2)
})

test('l indicateur d onglet rejoint l onglet actif', async ({ page }) => {
  await page.getByRole('tab', { name: 'Corbeille' }).click()
  await page.getByRole('tab', { name: 'Historique' }).click()
  await page.getByRole('tab', { name: 'Accès' }).click()
  await expect(page.getByRole('tab', { name: 'Accès' })).toHaveAttribute('aria-selected', 'true')

  // Le pouce de RubberSegment se dessine par clip-path : il doit finir calé sur l'onglet actif.
  await expect.poll(() => page.evaluate(() => {
    const track = document.querySelector('.vault-tabs')
    const thumb = track?.querySelector('.rubber-segment__thumb')
    const active = track?.querySelector('[role="tab"][aria-selected="true"]')
    if (!thumb || !active) return false
    const inset = /inset\(([\d.]+)px ([\d.]+)px/.exec(thumb.style.clipPath)
    if (!inset) return false
    const trackRect = thumb.getBoundingClientRect()
    const activeRect = active.getBoundingClientRect()
    const right = Number(inset[2])
    return Math.abs((trackRect.right - right) - activeRect.right) < 2
  })).toBe(true)
})

test('la palette restaure le focus au champ de recherche', async ({ page }) => {
  const search = page.locator('#search-input')
  await search.focus()
  await page.keyboard.press('Control+K')
  await expect(page.locator('#command-search')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(search).toBeFocused()
})

test('la recherche tolere les fautes et copie directement le mot de passe', async ({ page }) => {
  await page.keyboard.press('Control+K')
  await page.locator('#command-search').fill('Gogle')
  await page.getByRole('button', { name: 'Mot de passe Google' }).click()

  await expect.poll(() => page.evaluate(() => window.__copied)).toBe('Secret-123!')
  await expect(page.locator('#command-palette')).not.toHaveClass(/visible/)
})

test('affiche une vraie sante du coffre avec conseils actionnables', async ({ page }) => {
  await page.locator('#new-access').click()
  await page.locator('#plateforme').fill('Ancien sans 2FA')
  await page.locator('#mdp').fill('abc')
  await page.locator('#entry-site').fill('gist.github.com')
  await page.locator('.btn-ajouter').click()
  await page.locator('#new-access').click()
  await page.locator('#plateforme').fill('Forum sans 2FA')
  await page.locator('#mdp').fill('Long-secret-42!Unique')
  await page.locator('#entry-site').fill('forum.example.org')
  await page.locator('.btn-ajouter').click()

  await page.getByRole('tab', { name: 'Santé' }).click()
  await expect(page.getByRole('heading', { name: 'Mots de passe faibles' })).toBeVisible()
  const twoFactorCard = page.locator('.health-card').filter({ has: page.getByRole('heading', { name: 'Double vérification non activée' }) })
  await expect(twoFactorCard.locator('header strong')).toHaveText('1')
  await expect(twoFactorCard).toContainText('Ancien sans 2FA')
  await expect(twoFactorCard).not.toContainText('Forum sans 2FA')
  await expect(page.getByRole('heading', { name: 'Accès sans adresse de site' })).toBeVisible()
  await twoFactorCard.getByRole('button', { name: /Ancien sans 2FA/ }).click()
  await expect(page.locator('.entry-drawer')).toBeVisible()
})

test('le verrouillage ferme les surfaces sensibles et ignore une sauvegarde tardive', async ({ page }) => {
  await page.evaluate(() => localStorage.setItem('clave-lock-hotkey', 'Ctrl+L'))
  await page.reload()
  await expect(page.getByTestId('vault-workspace')).toBeVisible()

  await page.locator('#new-access').click()
  await page.locator('#plateforme').fill('Operation lente')
  await page.locator('#mdp').fill('Secret-tardif-42!')
  await page.locator('.btn-ajouter').click()
  await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', ctrlKey: true, bubbles: true })))

  await expect(page.getByRole('heading', { name: /Clave/ })).toBeVisible()
  await expect(page.locator('.entry-drawer')).toHaveCount(0)
  await page.waitForTimeout(450)
  await expect(page.getByTestId('vault-workspace')).toHaveCount(0)
  await expect(page.getByText('Operation lente')).toHaveCount(0)
})

test('le verrouillage ferme une sauvegarde ouverte', async ({ page }) => {
  await page.evaluate(() => localStorage.setItem('clave-lock-hotkey', 'Ctrl+L'))
  await page.reload()
  await page.locator('#settings-button').click()
  await page.getByRole('button', { name: 'Sauvegarde' }).click()
  await page.locator('#settings-export-vault').click()
  await expect(page.getByRole('dialog')).toBeVisible()

  await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', ctrlKey: true, bubbles: true })))
  await expect(page.getByTestId('vault-workspace')).toHaveCount(0)
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('verrouille le coffre apres une reprise de veille', async ({ page }) => {
  await page.evaluate(() => {
    const now = Date.now
    Date.now = () => now() + 7000
  })
  await expect(page.getByTestId('vault-workspace')).toHaveCount(0, { timeout: 2500 })
})

test('copie un code TOTP depuis la ligne d accès', async ({ page }) => {
  // Le décompte est calé sur les secondes réelles, même si le rendu prend du temps.
  await page.clock.setFixedTime(new Date('2026-01-01T12:00:08Z'))
  await page.reload()
  await expect(page.getByText('123 456')).toBeVisible()
  await expect(page.getByText('22 s')).toBeVisible()
  await page.getByRole('button', { name: 'Copier le code temporaire de Google' }).click()
  await expect.poll(() => page.evaluate(() => window.__copied)).toBe('123456')
})

test('les codes 2FA se chargent automatiquement selon les lignes visibles', async ({ page }) => {
  await page.addInitScript(() => { window.__manyCodes = true })
  await page.reload()
  const rows = page.locator('.entry-row')
  const first = rows.first().locator('.entry-totp-pill')
  await expect(first).toHaveText('100 000')
  await expect(rows.nth(1).locator('.entry-totp-pill')).toHaveText('100 001')
  const read = () => page.evaluate(() => window.__calls.filter(c => c.command === 'generer_totp').map(c => c.args))
  expect((await read()).some(args => args.cible.index === 39)).toBe(false)
  await rows.last().scrollIntoViewIfNeeded()
  await expect(rows.last().locator('.entry-totp-pill')).toHaveText('100 039')
  await expect(first).toHaveCount(0)
  expect((await read()).some(args => args.demande)).toBe(false)
})

test('la taille du code 2FA reste stable au défilement et pendant le renouvellement', async ({ page }) => {
  await page.clock.install()
  await page.addInitScript(() => { window.__manyCodes = true })
  await page.reload()
  const rows = page.locator('.entry-row')
  await expect(rows.first().locator('.entry-totp-pill')).toHaveText('100 000')
  await page.evaluate(() => {
    const core = window.__TAURI__.core
    const invoke = core.invoke
    window.batches = []
    core.invoke = async (command, args) => {
      if (command !== 'generer_codes_totp') return invoke(command, args)
      const targets = args.cibles
      window.batches.push(targets.map(t => t.index))
      if (targets.some(t => t.index === 39)) {
        await new Promise(resolve => { window.finishRead = resolve })
      }
      return targets.map(t => ({
        code: String((window.renew ? 200000 : 100000) + t.index),
        expires_at: Math.floor(Date.now() / 1000) + 30,
      }))
    }
  })
  const button = rows.last().locator('.totp-value')
  const dimensions = () => button.evaluate(el => {
    const digits = el.querySelector('span')
    return [el.offsetWidth, el.offsetHeight, digits.offsetWidth, getComputedStyle(digits).fontSize]
  })
  await rows.last().scrollIntoViewIfNeeded()
  await expect.poll(() => page.evaluate(() => !!window.finishRead)).toBe(true)
  const loading = await dimensions()
  await page.evaluate(() => { window.finishRead(); window.finishRead = null })
  await expect(button).toContainText('100 039')
  const ready = await dimensions()
  expect(loading).toEqual(ready)
  await page.evaluate(() => { window.renew = true; window.batches = [] })
  await page.clock.runFor(30_000)
  await expect.poll(() => page.evaluate(() => !!window.finishRead)).toBe(true)
  await expect(button).not.toContainText('100 039')
  expect(await dimensions()).toEqual(ready)
  const batches = await page.evaluate(() => window.batches)
  expect(batches).toHaveLength(1)
  expect(batches[0]).toContain(38)
  expect(batches[0]).toContain(39)
  await page.evaluate(() => window.finishRead())
  await expect(button).toContainText('200 039')
  expect(await dimensions()).toEqual(ready)
})

test('la ligne et la fiche partagent le code 2FA et le renouvellent ensemble', async ({ page }) => {
  await page.clock.install()
  await page.reload()
  const codes = page.locator('.entry-totp-pill')
  const requests = () => page.evaluate(() => window.__calls.filter(c => c.command === 'generer_totp').length)
  await expect(codes).toHaveText(['123 456'])
  await page.getByRole('button', { name: 'Afficher Google', exact: true }).press('Enter')
  await expect(codes).toHaveText(['123 456', '123 456'])
  expect(await requests()).toBe(1)
  await page.evaluate(() => {
    const core = window.__TAURI__.core
    const invoke = core.invoke
    core.invoke = async (command, args) => {
      const result = await invoke(command, args)
      return command === 'generer_codes_totp' ? [{ ...result[0], code: '007890' }] : result
    }
  })
  await page.clock.runFor(22_000)
  await expect(codes).toHaveText(['007 890', '007 890'])
  expect(await requests()).toBe(2)
})

test('au retour dans Clave, un nouveau code remplace la réponse reçue en retard', async ({ page }) => {
  const codes = page.locator('.entry-totp-pill')
  await expect(codes).toHaveText('123 456')
  await page.evaluate(() => {
    window.setHidden = hidden => {
      Object.defineProperty(document, 'hidden', { value: hidden, configurable: true })
      document.dispatchEvent(new Event('visibilitychange'))
    }
    const core = window.__TAURI__.core
    const invoke = core.invoke
    core.invoke = (command, args) => {
      if (command !== 'generer_codes_totp') return invoke(command, args)
      if (window.releaseCode) return Promise.resolve([{ code: '098765', remaining: 20 }])
      return new Promise(resolve => { window.releaseCode = () => resolve([{ code: '999999', remaining: 10 }]) })
    }
    window.setHidden(true)
  })
  await expect(codes).toHaveCount(0)
  await page.evaluate(() => window.setHidden(false))
  await expect.poll(() => page.evaluate(() => !!window.releaseCode)).toBe(true)
  await page.evaluate(() => { window.setHidden(true); window.setHidden(false) })
  await expect(codes).toHaveText('098 765')
  await page.evaluate(() => window.releaseCode())
  await expect(codes).toHaveText('098 765')
})

test('configure la longueur et les caracteres du generateur', async ({ page }) => {
  await page.locator('#new-access').click()
  const length = page.getByRole('slider', { name: 'Longueur' })
  await length.focus()
  for (let step = 0; step < 8; step += 1) await length.press('ArrowRight')
  await expect(page.locator('#generator-length-value')).toHaveText('28')
  await page.locator('#generator-symbols').uncheck()
  await page.locator('#generator-readable').check()
  await page.locator('#generer').click()

  const password = await page.locator('#mdp').inputValue()
  expect(password).toHaveLength(28)
  expect(password).toMatch(/^[A-Za-z2-9]+$/)
  expect(password).not.toMatch(/[Il1O0o]/)
})

test('les boutons de longueur suivent le curseur et respectent les limites du générateur', async ({ page }) => {
  await page.locator('#new-access').click()
  const slider = page.getByRole('slider', { name: 'Longueur' })
  const less = page.getByRole('button', { name: 'Diminuer la longueur' })
  const more = page.getByRole('button', { name: 'Augmenter la longueur' })
  const password = page.locator('#mdp')
  await expect(more).toBeVisible()
  await more.click()
  await expect(slider).toHaveAttribute('aria-valuenow', '21')
  await expect(password).toHaveValue('')
  await page.locator('#generer').click()
  await expect(password).toHaveValue(/^.{21}$/)
  await less.press('Enter')
  expect(await password.inputValue()).toHaveLength(20)
  await expect(page.locator('#generator-length-value')).toHaveText('20')
  await password.fill('Choix manuel')
  await slider.press('Home')
  await expect(less).toBeDisabled()
  await more.press('Space')
  await expect(slider).toHaveAttribute('aria-valuenow', '9')
  await slider.press('End')
  await expect(more).toBeDisabled()
  await less.click()
  await expect(slider).toHaveAttribute('aria-valuenow', '63')
  await expect(password).toHaveValue('Choix manuel')
})

test('regenere le mot de passe genere quand une option change', async ({ page }) => {
  await page.locator('#new-access').click()
  await page.locator('#generer').click()
  await expect(page.locator('#mdp')).toHaveValue(/^.{20}$/)
  await page.getByRole('group', { name: 'Longueurs rapides' }).getByRole('button', { name: '32' }).click()
  await expect(page.locator('#generator-length-value')).toHaveText('32')
  await expect(page.locator('#mdp')).toHaveValue(/^.{32}$/)

  await page.locator('#mdp').fill('Saisi-a-la-main')
  await page.locator('#generator-numbers').uncheck()
  await page.waitForTimeout(300)
  await expect(page.locator('#mdp')).toHaveValue('Saisi-a-la-main')
})

test('affiche Steam hors ligne et retire le logo dès que le domaine change', async ({ page }) => {
  await page.locator('#new-access').click()
  const site = page.locator('#entry-site')
  await site.fill('store.steampowered.com/login')
  const logo = page.locator('.site-icon-preview img')
  await expect(logo).toHaveAttribute('src', /^data:image\/svg\+xml;base64,/)
  await expect.poll(() => logo.evaluate(img => img.naturalWidth)).toBeGreaterThan(0)
  const steamLogo = await logo.getAttribute('src')
  await site.fill('https://steam.com')
  await expect(logo).toHaveAttribute('src', steamLogo)
  await expect(site).toHaveValue('https://steam.com')
  await site.fill('steampowered.com.example.org')
  await expect(logo).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => window.__calls.some(call =>
    call.command === 'resoudre_icone_site' && call.args.site === 'https://steampowered.com.example.org'
  ))).toBe(true)
})

test('resout le favicon du site sans bloquer le formulaire', async ({ page }) => {
  await page.locator('#new-access').click()
  await page.locator('#plateforme').fill('Aternos')
  await page.locator('#mdp').fill('Secret-123!')
  await page.locator('#entry-site').fill('http://aternos.org/login')
  await expect(page.locator('.site-icon-preview img')).toHaveAttribute('src', /data:image\/png;base64/)
  expect(await page.evaluate(() => window.__calls.findLast(call => call.command === 'resoudre_icone_site')?.args.site)).toBe('https://aternos.org')
  await page.locator('.btn-ajouter').click()
  await expect.poll(() => page.evaluate(() => window.__calls.findLast((call) => call.command === 'ajouter')?.args.site)).toBe('http://aternos.org/login')
  const aternosRow = page.getByRole('article').filter({ hasText: 'Aternos' })
  await expect(aternosRow.locator('img.entry-avatar-image')).toHaveAttribute('src', /data:image\/png;base64/)
})

test('affiche des libelles utilisateur et l aide import', async ({ page }) => {
  await expect(page.locator('body')).not.toContainText('AES-GCM')
  await expect(page.locator('body')).not.toContainText('Générer un secret')
  await page.locator('#settings-button').click()
  const nav = page.getByRole('navigation', { name: 'Sections des paramètres' })
  const backup = nav.getByRole('button', { name: 'Sauvegarde', exact: true })
  await backup.click()
  await expect(backup).toHaveAttribute('aria-selected', 'true')
  const panel = page.locator('[data-settings-panel="backup"]')
  await expect(panel).toBeVisible()
  const guide = panel.locator('.import-tutorial')
  await expect(guide.getByRole('heading', { name: 'Importer depuis un navigateur' })).toBeVisible()
  await expect(guide.getByRole('heading', { name: /Quel bouton choisir/ })).toBeVisible()
  for (const name of ['Créer une sauvegarde', 'Importer une sauvegarde']) {
    await expect(panel.getByRole('button', { name, exact: true })).toBeVisible()
    await expect(guide.getByText(name, { exact: true })).toBeVisible()
  }
  await expect(guide.getByText(/Vérifiez la liste affichée/)).toBeVisible()
  await expect(guide.getByText(/Supprimez ensuite le fichier/)).toBeVisible()
  await expect(guide.getByRole('link', { name: /Chrome/ })).toHaveAttribute('href', /support\.google\.com/)
  await expect(guide.getByRole('link', { name: /Bitwarden/ })).toHaveAttribute('href', /bitwarden\.com/)
})

test('renomme un espace depuis son menu contextuel', async ({ page }) => {
  await page.locator('.categories li').first().click({ button: 'right' })
  await expect(page.locator('#category-menu')).toHaveClass(/visible/)
  await page.locator('#menu-rename').click()
  await page.locator('#rename-input').fill('Personnel')
  await page.locator('#confirm-rename').click()
  await expect(page.getByRole('button', { name: /Personnel/ })).toBeVisible()
})

test('ferme une boîte de dialogue avec Echap', async ({ page }) => {
  await page.locator('.categories li').first().click({ button: 'right' })
  await page.locator('#menu-rename').click()
  await expect(page.getByRole('dialog', { name: 'Renommer la catégorie' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: 'Renommer la catégorie' })).toHaveCount(0)
})

test('ouvre les tâches dans la page, sans fenêtre modale, et restaure le focus', async ({ page }) => {
  await page.locator('#settings-button').click()
  await page.getByRole('button', { name: 'Sauvegarde' }).click()
  const trigger = page.locator('#settings-export-vault')
  await trigger.focus()
  await trigger.click()

  const dialog = page.getByRole('dialog', { name: 'Créer une sauvegarde' })
  await expect(dialog).toBeVisible()
  await expect(page.locator('#backup-password')).toBeFocused()
  expect(await dialog.evaluate((element) => element.parentElement?.id === 'task-slot')).toBe(true)
  await expect(page.locator('dialog[open]')).toHaveCount(0)

  await page.locator('#cancel-backup').click()
  await expect(dialog).toHaveCount(0)
  await expect(trigger).toBeFocused()
})

test('navigue dans un menu contextuel au clavier et rend le focus au contexte', async ({ page }) => {
  const category = page.locator('.categories li button').first()
  await category.focus()
  await category.click({ button: 'right' })

  const rename = page.locator('#menu-rename')
  const remove = page.locator('#menu-delete')
  await expect(rename).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(remove).toBeFocused()
  await page.keyboard.press('Home')
  await expect(rename).toBeFocused()
  await page.keyboard.press('End')
  await expect(remove).toBeFocused()
  await page.keyboard.press('Escape')

  await expect(page.locator('#category-menu')).toHaveCount(0)
  await expect(category).toBeFocused()
})

test('conserve une région live même sans notification visible', async ({ page }) => {
  const region = page.locator('#toast')
  await expect(region).toHaveCount(1)
  await expect(region).toHaveAttribute('role', 'status')
  await expect(region).toBeEmpty()

  await page.locator('#new-access').click()
  await page.locator('#plateforme').fill('Notification')
  await page.locator('#mdp').fill('Secret-Notification-123!')
  await page.locator('.btn-ajouter').click()
  await expect(region).toContainText('Accès ajouté.')
})

test('exporte une sauvegarde depuis les paramètres', async ({ page }) => {
  await page.locator('#settings-button').click()
  await page.getByRole('button', { name: 'Sauvegarde' }).click()
  await page.locator('#settings-export-vault').click()
  await expect(page.getByRole('dialog', { name: 'Créer une sauvegarde' })).toBeVisible()
  await page.locator('#backup-password').fill('Exemple')
  await expect(page.locator('#confirm-backup')).toBeDisabled()
  await page.locator('#backup-password').fill('Exemple fictif 8')
  await page.locator('#confirm-backup').click()

  await expect.poll(() => page.evaluate(() => window.__calls.some((call) => call.command === 'exporter' && call.args.password === 'Exemple fictif 8'))).toBe(true)
})

test('prévisualise puis importe un fichier navigateur', async ({ page }) => {
  await page.locator('#settings-button').click()
  await page.getByRole('button', { name: 'Sauvegarde' }).click()
  await page.locator('#settings-import-browser').click()

  await expect(page.getByRole('dialog', { name: 'Accès trouvés' })).toBeVisible()
  await page.locator('#confirm-import-preview').click()
  await expect(page.getByRole('button', { name: /Import navigateur/ })).toBeVisible()
})

test('affiche un retour clair quand le fichier navigateur ne contient aucun mot de passe', async ({ page }) => {
  await page.locator('#settings-button').click()
  await page.getByRole('button', { name: 'Sauvegarde' }).click()
  await page.evaluate(() => { window.__emptyImport = true })
  await page.locator('#settings-import-browser').click()

  await expect(page.getByRole('dialog', { name: 'Accès trouvés' })).toHaveCount(0)
  await expect(page.locator('#toast')).toContainText('Aucun mot de passe')
})

test('recherche une mise a jour via le plugin updater Tauri v2 sans global updater', async ({ page }) => {
  await page.evaluate(() => {
    delete window.__TAURI__.updater
    window.__updaterMetadata = {
      rid: 42,
      version: '0.4.0',
      currentVersion: '0.3.0',
      date: '2026-08-09',
      body: 'Nouvelle version disponible',
    }
  })
  await page.locator('#settings-button').click()
  await page.getByRole('button', { name: 'À propos' }).click()
  await page.locator('#check-update').click()

  await expect(page.locator('#update-status')).toContainText('Version 0.4.0 disponible')
  await expect(page.locator('#install-update')).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.__calls.some((call) => call.command === 'plugin:updater|check'))).toBe(true)
})

test('affiche un message clair si le manifeste de mise a jour est absent', async ({ page }) => {
  await page.evaluate(() => {
    delete window.__TAURI__.updater
    window.__updaterError = 'Could not fetch a valid release JSON from the remote'
  })
  await page.locator('#settings-button').click()
  await page.getByRole('button', { name: 'À propos' }).click()
  await page.locator('#check-update').click()

  await expect(page.locator('#update-status')).toContainText('Aucune mise à jour publiée')
})

test('ne vide la corbeille qu apres un appui maintenu', async ({ page }) => {
  await page.getByRole('tab', { name: 'Corbeille' }).click()
  const button = page.locator('#empty-trash')
  await expect(button).toBeVisible()
  const emptied = () => page.evaluate(() => window.__calls.some((call) => call.command === 'vider_corbeille'))

  await button.click()
  await page.waitForTimeout(400)
  expect(await emptied()).toBe(false)

  await button.hover()
  await page.mouse.down()
  await page.waitForTimeout(1900)
  await page.mouse.up()
  await expect.poll(emptied).toBe(true)
})

test('les consultations restent ciblées et les copies ne demandent pas le mot de passe', async ({ page }) => {
  const snapshots = await page.evaluate(async () => {
    const { invoke } = window.__TAURI__.core
    return Promise.all(['charger', 'charger_historique', 'charger_corbeille', 'analyser_coffre'].map(name => invoke(name)))
  })
  expect(JSON.stringify(snapshots)).not.toMatch(/Secret-123!|Note réservée|JBSWY3DPEHPK3PXP|"(mdp|notes|totp_secret)":/)
  const entry = snapshots[0].categories.Perso[0]
  expect(snapshots[3].indicators[entry.reference]).toBeDefined()
  await page.getByRole('button', { name: 'Afficher Google' }).press('Enter')
  await page.getByRole('button', { name: 'Copier le mot de passe', exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.__copied)).toBe('Secret-123!')
  const calls = await page.evaluate(() => window.__calls)
  expect(calls.some(c => c.command.startsWith('consulter_'))).toBeFalsy()
  for (const command of ['generer_totp', 'copier_mot_de_passe']) {
    const { args } = calls.find(c => c.command === command)
    expect(args.cible).toEqual({ categorie: 'Perso', index: 0, reference: entry.reference })
    expect(JSON.stringify(args)).not.toMatch(/Secret-123!|JBSWY3DPEHPK3PXP/)
  }
  await page.locator('#detail-reveal').click()
  await expect(page.locator('.detail-secret')).toHaveText('Secret-123!')
  await page.locator('#detail-reveal').click()
  await expect(page.locator('.detail-secret')).not.toContainText('Secret-123!')
  await page.getByRole('button', { name: 'Afficher les notes' }).click()
  await expect(page.locator('.detail-notes')).toHaveText('Note réservée')
})

test('le formulaire préserve les champs non consultés et non modifiés', async ({ page }) => {
  await page.getByRole('button', { name: 'Afficher Google' }).press('Enter')
  await page.locator('#detail-edit').click()
  for (const id of ['mdp', 'entry-notes', 'entry-totp']) await expect(page.locator('#' + id)).toHaveValue('')
  await page.locator('.btn-ajouter').click()
  await expect.poll(() => page.evaluate(() => window.__calls.find(c => c.command === 'modifier')?.args))
    .toMatchObject({ mdp: null, notes: null, totpSecret: null })
  expect(await page.evaluate(() => window.__calls.some(c => c.command.startsWith('consulter_')))).toBe(false)
})

test('la modification garde le mot de passe masqué puis permet de le corriger après révélation', async ({ page }) => {
  await page.getByRole('button', { name: 'Afficher Google' }).press('Enter')
  await page.locator('#detail-edit').click()
  const field = page.locator('#mdp')
  await expect(field).toHaveAttribute('placeholder', /^•+$/)
  await expect(field).toHaveValue('')
  await page.getByRole('button', { name: 'Afficher le mot de passe' }).click()
  await expect(field).toHaveValue('Secret-123!')
  await field.press('End')
  await field.pressSequentially('xy')
  await expect(field).toHaveAttribute('type', 'text')
  await expect(field).toHaveValue('Secret-123!xy')
  await page.evaluate(() => window.dispatchEvent(new Event('blur')))
  await expect(field).toHaveAttribute('type', 'password')
  await page.locator('.btn-ajouter').click()
  await expect.poll(() => page.evaluate(() => window.__calls.find(c => c.command === 'modifier')?.args.mdp)).toBe('Secret-123!xy')
})

test('une lecture tardive du mot de passe ne remplace pas la saisie en cours', async ({ page }) => {
  await page.getByRole('button', { name: 'Afficher Google' }).press('Enter')
  await page.locator('#detail-edit').click()
  await page.evaluate(() => {
    const core = window.__TAURI__.core
    const invoke = core.invoke
    core.invoke = (command, args) => command === 'consulter_mot_de_passe'
      ? new Promise(resolve => { window.finishRead = () => resolve('Ancienne valeur') })
      : invoke(command, args)
  })
  await page.getByRole('button', { name: 'Afficher le mot de passe' }).click()
  const field = page.locator('#mdp')
  await expect(field).toHaveAttribute('aria-busy', 'true')
  await field.fill('Nouvelle valeur')
  await page.evaluate(() => window.finishRead())
  await expect(field).toHaveAttribute('aria-busy', 'false')
  await expect(field).toHaveAttribute('type', 'password')
  await expect(field).toHaveValue('Nouvelle valeur')
})

test('si la lecture groupée échoue, le code 2FA apparaît sans clic et reste copiable', async ({ page }) => {
  await page.addInitScript(() => {
    window.addEventListener('DOMContentLoaded', () => {
      const core = window.__TAURI__.core
      const invoke = core.invoke
      core.invoke = (command, args) => command === 'generer_codes_totp'
        ? Promise.reject(new Error('Lecture groupée indisponible'))
        : invoke(command, args)
    })
  })
  await page.reload()
  await expect(page.locator('.entry-totp-pill')).toHaveText('123 456')
  expect(await page.evaluate(() => window.__calls.some(c => c.args.demande))).toBe(false)
  await page.getByRole('button', { name: 'Copier le code temporaire de Google' }).click()
  await expect.poll(() => page.evaluate(() => window.__copied)).toBe('123456')
})

test('la liste et la fiche reprennent automatiquement la lecture 2FA après une interruption', async ({ page }) => {
  await page.clock.install()
  await page.reload()
  const codes = page.locator('.entry-totp-pill')
  await expect(codes).toHaveText('123 456')
  await page.getByRole('button', { name: 'Afficher Google', exact: true }).press('Enter')
  await expect(codes).toHaveText(['123 456', '123 456'])
  await page.evaluate(() => { window.__codeUnavailable = true })
  await page.clock.runFor(24_000)
  await expect(codes).toHaveCount(0)
  await expect(page.getByText('Voir 2FA')).toHaveCount(0)
  const reads = () => page.evaluate(() => window.__calls.filter(c => c.command === 'generer_totp').length)
  const before = await reads()
  await page.evaluate(() => { window.__codeUnavailable = false })
  await page.clock.runFor(4_000)
  await expect(codes).toHaveText(['123 456', '123 456'])
  expect(await reads()).toBe(before + 1)
})

test('le verrouillage arrête les tentatives automatiques de lecture 2FA', async ({ page }) => {
  await page.clock.install()
  await page.addInitScript(() => { window.__codeUnavailable = true })
  await page.reload()
  const reads = () => page.evaluate(() => window.__calls.filter(c => c.command === 'generer_totp').length)
  await expect.poll(reads).toBeGreaterThan(0)
  await page.clock.runFor(10_000)
  const attempts = await reads()
  expect(attempts).toBeLessThanOrEqual(6)
  await page.evaluate(() => window.__systemLock())
  await expect(page.getByTestId('vault-workspace')).toHaveCount(0)
  await page.clock.fastForward(31_000)
  expect(await reads()).toBe(attempts)
})

test('la perte de focus annule aussi une révélation en cours', async ({ page }) => {
  await page.getByRole('button', { name: 'Afficher Google' }).press('Enter')
  await page.evaluate(() => {
    const core = window.__TAURI__.core
    const invoke = core.invoke
    core.invoke = async (name, args) => {
      if (name === 'consulter_mot_de_passe') window.dispatchEvent(new Event('blur'))
      return invoke(name, args)
    }
  })
  await page.locator('#detail-reveal').click()
  await expect(page.locator('.detail-secret')).not.toHaveText('Secret-123!')
  await expect(page.locator('#detail-reveal')).toHaveAccessibleName('Afficher le mot de passe')
})

test('une révélation en vol reste invisible après le verrouillage', async ({ page }) => {
  await page.getByRole('button', { name: 'Afficher Google' }).press('Enter')
  await page.evaluate(() => {
    const core = window.__TAURI__.core
    const invoke = core.invoke
    core.invoke = (name, args) => name === 'consulter_mot_de_passe'
      ? new Promise(resolve => { window.__finish = () => resolve('SECRET-TARDIF') })
      : invoke(name, args)
  })
  await page.locator('#detail-reveal').click()
  await page.waitForFunction(() => !!window.__finish)
  await page.evaluate(() => window.__systemLock())
  await expect(page.getByTestId('vault-workspace')).toHaveCount(0)
  await page.evaluate(() => window.__finish())
  await expect(page.locator('body')).not.toContainText('SECRET-TARDIF')
})

test('une analyse indisponible ne donne pas de faux bilan de santé', async ({ page }) => {
  await page.addInitScript(() => { window.__analysisError = true })
  await page.reload()
  await page.getByRole('tab', { name: 'Santé' }).click()
  await expect(page.getByText('Analyse indisponible', { exact: true })).toBeVisible()
  await expect(page.locator('#duplicate-card')).toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'Mots de passe faibles' })).toHaveCount(0)
  await expect(page.locator('.security-summary')).not.toContainText('Tout va bien')
})

test('une copie refusée ne déclenche aucune coche de réussite', async ({ page }) => {
  await page.evaluate(() => {
    const core = window.__TAURI__.core
    const invoke = core.invoke
    core.invoke = (name, args) => name === 'copier_mot_de_passe'
      ? Promise.reject(new Error('Presse-papiers occupé.'))
      : invoke(name, args)
  })
  await page.locator('.entry-copy').click()
  await expect(page.getByText('Presse-papiers occupé.', { exact: true }).first()).toBeVisible()
  await expect(page.locator('.entry-copy')).not.toHaveClass(/is-done/)
  await page.getByRole('button', { name: 'Afficher Google' }).press('Enter')
  const copy = page.getByRole('button', { name: 'Copier le mot de passe', exact: true })
  await copy.click()
  await expect(copy).not.toHaveClass(/is-done/)
  expect(await page.evaluate(() => window.__copied)).toBeUndefined()
})

test('la consultation expire 30 secondes après la demande et au changement de fenêtre', async ({ page }) => {
  await page.clock.install()
  await page.reload()
  await page.getByRole('button', { name: 'Afficher Google' }).press('Enter')
  const field = page.locator('.detail-secret')
  await page.locator('#detail-reveal').click()
  await expect(field).toHaveText('Secret-123!')
  await page.clock.runFor(30_100)
  await expect(field).not.toHaveAttribute('data-revealed', 'true')
  await expect(field).not.toContainText('Secret-123!')
  await page.getByRole('button', { name: 'Afficher les notes' }).click()
  await expect(page.locator('.detail-notes')).toHaveText('Note réservée')
  await page.evaluate(() => window.dispatchEvent(new Event('blur')))
  await expect(page.locator('.detail-notes')).toBeEmpty()
  await page.evaluate(() => {
    const core = window.__TAURI__.core
    const invoke = core.invoke
    core.invoke = (name, args) => name === 'consulter_mot_de_passe'
      ? new Promise(resolve => { window.__finish = () => resolve('SECRET-EXPIRÉ') })
      : invoke(name, args)
  })
  await page.locator('#detail-reveal').click()
  await page.waitForFunction(() => !!window.__finish)
  await page.clock.runFor(30_100)
  await page.evaluate(() => window.__finish())
  await page.clock.runFor(100)
  await expect(field).toBeVisible()
  await expect(field).not.toContainText('SECRET-EXPIRÉ')
})

test('un téléchargement interrompu libère l’URL de la sauvegarde', async ({ page }) => {
  await page.locator('#settings-button').click()
  await page.getByRole('button', { name: 'Sauvegarde' }).click()
  await page.locator('#settings-export-vault').click()
  await page.locator('#backup-password').fill('Exemple fictif 8')
  await page.evaluate(() => {
    const revoke = URL.revokeObjectURL.bind(URL)
    URL.revokeObjectURL = url => {
      revoke(url)
      if (url === window.__interruptedUrl) window.__released = true
    }
    HTMLAnchorElement.prototype.click = function () {
      window.__interruptedUrl = this.href
      throw new Error('Téléchargement interrompu.')
    }
  })
  await page.locator('#confirm-backup').click()
  await expect.poll(() => page.evaluate(() => window.__released)).toBe(true)
  await expect(page.getByRole('dialog', { name: 'Créer une sauvegarde' })).toBeVisible()
})

test('annule le lot natif sans transmettre de fichier ni de secret à l’interface', async ({ page }) => {
  const logged = []
  page.on('console', message => logged.push(message.text()))
  await page.locator('#settings-button').click()
  await page.getByRole('button', { name: 'Sauvegarde' }).click()
  await page.locator('#settings-import-browser').click()
  await expect(page.locator('#import-preview-list')).toContainText('Compte importé')
  await expect(page.locator('body')).not.toContainText('Import-Secret-123!')
  await page.locator('#cancel-import-preview').click()
  await expect(page.locator('#import-preview-list')).toHaveCount(0)
  const calls = await page.evaluate(() => window.__calls.filter(c => c.command.includes('import')))
  expect(calls.map(c => [c.command, c.args])).toEqual([
    ['previsualiser_import', { sauvegarde: false }], ['annuler_import', { lot: 'demo' }],
  ])
  expect(logged.join(' ')).not.toContain('Import-Secret-123!')
})

test('quitter la fiche détruit le brouillon et les notes privées', async ({ page }) => {
  await page.locator('#new-access').click()
  await page.locator('#mdp').fill('Brouillon-42!')
  await page.locator('#entry-notes').fill('Note du brouillon')
  await page.locator('#entry-totp').fill('JBSWY3DPEHPK3PXP')
  await page.locator('#settings-button').click()
  await page.locator('#close-settings').click()
  await expect(page.locator('#new-access')).toBeVisible()
  await expect(page.locator('#mdp')).toHaveCount(0)
  await page.locator('#new-access').click()
  for (const id of ['mdp', 'entry-notes', 'entry-totp']) await expect(page.locator('#' + id)).toHaveValue('')
})

test('si le code 2FA expire pendant la lecture, Clave demande la période suivante', async ({ page }) => {
  await page.clock.install()
  await page.reload()
  await expect(page.locator('.entry-totp-pill')).toHaveText('123 456')
  await page.evaluate(() => {
    const core = window.__TAURI__.core
    const invoke = core.invoke
    window.reads = 0
    core.invoke = async (command, args) => {
      if (command !== 'generer_codes_totp') return invoke(command, args)
      window.reads++
      const now = Math.floor(Date.now() / 1000)
      if (window.reads === 1) {
        await new Promise(resolve => setTimeout(resolve, 1300))
        return [{ code: '999999', expires_at: now + 1 }]
      }
      return [{ code: '098765', expires_at: now + 29 }]
    }
  })
  await page.clock.runFor(24_000)
  await expect(page.locator('.entry-totp-pill')).toHaveText('098 765')
  expect(await page.evaluate(() => window.reads)).toBe(2)
})

test('la réponse 2FA expirée ne réaffiche pas le code', async ({ page }) => {
  await page.addInitScript(() => {
    window.addEventListener('DOMContentLoaded', () => {
      const core = window.__TAURI__.core
      const invoke = core.invoke
      core.invoke = (name, args) => name === 'generer_codes_totp'
        ? Promise.resolve([{ code: '999999', remaining: 30, expires_at: 1 }])
        : invoke(name, args)
    })
  })
  await page.reload()
  await expect(page.getByRole('button', { name: 'Copier le code temporaire de Google' })).toBeVisible()
  await expect(page.getByText('Voir 2FA')).toHaveCount(0)
  await expect(page.locator('.entry-totp-pill')).toHaveCount(0)
})

test('le mot de passe de sauvegarde quitte le champ dès la confirmation', async ({ page }) => {
  await page.locator('#settings-button').click()
  await page.getByRole('button', { name: 'Sauvegarde' }).click()
  await page.locator('#settings-import-vault').click()
  await page.locator('#backup-password').fill('Synthétique-42!')
  await page.evaluate(() => {
    const core = window.__TAURI__.core
    const invoke = core.invoke
    core.invoke = (name, args) => name === 'importer'
      ? new Promise((_, reject) => {
        window.__keys = Object.keys(args).sort()
        window.__interrupt = () => reject(new Error('Import interrompu'))
      })
      : invoke(name, args)
  })
  await page.locator('#confirm-backup').click()
  await expect(page.locator('#backup-password')).toHaveValue('')
  expect(await page.evaluate(() => window.__keys)).toEqual(['lot', 'password'])
  await page.evaluate(() => window.__interrupt())
  await expect(page.locator('#backup-password')).toBeEnabled()
})

test('un aperçu reçu après le retour au coffre est annulé', async ({ page }) => {
  await page.locator('#settings-button').click()
  await page.getByRole('button', { name: 'Sauvegarde' }).click()
  await page.evaluate(() => {
    const core = window.__TAURI__.core
    const invoke = core.invoke
    core.invoke = (name, args) => name === 'previsualiser_import'
      ? new Promise(resolve => {
        window.__finish = () => resolve({ lot: 'retard', entries: [{ plateforme: 'Tardif', index: 0, lot: 'retard' }] })
      })
      : invoke(name, args)
  })
  await page.locator('#settings-import-browser').click()
  await page.locator('#close-settings').click()
  await page.evaluate(() => window.__finish())
  await expect.poll(() => page.evaluate(() => window.__calls.some(c => c.command === 'annuler_import' && c.args.lot === 'retard'))).toBe(true)
  await expect(page.locator('#import-preview-list')).toHaveCount(0)
})

// Audit du 14/12/2026 : chaque scénario échouait avant sa correction.
async function failCommand(page, command, message) {
  await page.evaluate(([name, text]) => {
    const original = window.__TAURI__.core.invoke
    window.__TAURI__.core.invoke = (cmd, args) => cmd === name ? Promise.reject(new Error(text)) : original(cmd, args)
  }, [command, message])
}

test('une restauration de la corbeille qui échoue affiche l’erreur', async ({ page }) => {
  await failCommand(page, 'restaurer_corbeille', 'Restauration impossible.')
  await page.getByRole('tab', { name: 'Corbeille' }).click()
  await page.getByRole('button', { name: 'Restaurer l’accès' }).click()
  await expect(page.locator('#toast')).toContainText('Restauration impossible.')
})

test('une erreur d’un réglage ne remplace pas le statut de mise à jour', async ({ page }) => {
  await failCommand(page, 'set_autofill_enabled', 'Extension indisponible.')
  await page.locator('#settings-button').click()
  await page.getByRole('button', { name: 'Remplissage' }).click()
  await page.locator('#toggle-autofill').click()
  await expect(page.locator('#toast')).toContainText('Extension indisponible.')
  await page.getByRole('button', { name: 'À propos' }).click()
  await expect(page.locator('#update-status')).toHaveText('Version installée.')
})

test('la palette ouverte depuis les paramètres ramène à l’éditeur de l’accès', async ({ page }) => {
  await page.locator('#settings-button').click()
  await page.keyboard.press('Control+k')
  await page.locator('#command-search').fill('Google')
  await page.keyboard.press('Enter')
  await expect(page.locator('#plateforme')).toHaveValue('Google')
})

test('la palette ouvre le site avec le navigateur du système', async ({ page }) => {
  await page.keyboard.press('Control+k')
  await page.locator('#command-search').fill('Google')
  await page.keyboard.press('Control+o')
  await expect.poll(() => page.evaluate(() => window.__calls.find((call) => call.command === 'plugin:opener|open_url')?.args.url))
    .toBe('https://google.com')
  expect(await page.evaluate(() => window.__opened)).toBeUndefined()
})

test('le raccourci de verrouillage refuse une touche seule et Échap annule', async ({ page }) => {
  await page.locator('#settings-button').click()
  await page.getByRole('button', { name: 'Raccourcis' }).click()
  await page.locator('#record-lock-hotkey').click()
  await page.keyboard.press('a')
  await expect(page.locator('#toast')).toContainText('Ajoutez Ctrl, Alt ou ⌘')
  await page.locator('#record-lock-hotkey').click()
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+Shift+L')
  await expect(page.locator('#lock-hotkey-display')).toHaveText('Aucun')
  await page.locator('#record-lock-hotkey').click()
  await page.keyboard.press('Control+Shift+L')
  await expect(page.locator('#lock-hotkey-display')).toHaveText('Ctrl+Shift+L')
  // Pendant une nouvelle capture, l’ancien raccourci ne verrouille pas.
  await page.locator('#record-lock-hotkey').click()
  await page.keyboard.press('Control+Shift+L')
  await expect(page.locator('#settings-page')).toBeVisible()
})

test('un accès consulté apparaît aussitôt dans les récents', async ({ page }) => {
  await page.getByRole('button', { name: 'Afficher Google' }).click({ position: { x: 20, y: 10 } })
  await page.locator('#filter-recent').click()
  await expect(page.getByRole('button', { name: 'Afficher Google' })).toBeVisible()
})
