import { demoVault } from '../../src/dev/demoVault.js'
import { test, expect } from '@playwright/test'

test.beforeEach(async ({ page }) => {
  await page.addInitScript({ content: `window.demoVault = ${demoVault.toString()}` })
  await page.addInitScript(() => {
    // Ces scénarios décrivent le thème clair ; le thème sombre est le défaut de l’app.
    if (localStorage.getItem('clave-dark-mode') === null) localStorage.setItem('clave-dark-mode', 'false')
    const vault = { Perso: [] }
    const invoke = async (command, args = {}) => {
      if (command === 'signaler_activite') return undefined
      if (command === 'auth_status') return { configured: true, unlocked: true }
      if (command === 'charger') return structuredClone(vault)
      if (command === 'biometrie_status') return { isAvailable: false, isEnabled: false, biometryType: 'None' }
      if (command === 'ajouter') { vault[args.categorie].push({ plateforme: args.plateforme, email: args.email, mdp: args.mdp, site: args.site, notes: args.notes, totp_secret: args.totpSecret, icon_url: args.iconUrl, updated_at: Math.floor(Date.now() / 1000) }); return }
      if (command === 'modifier') { vault[args.categorie][args.index] = { ...vault[args.categorie][args.index], plateforme: args.plateforme, email: args.email, mdp: args.mdp ?? vault[args.categorie][args.index].mdp }; return }
      if (command === 'supprimer_acces') { vault[args.categorie].splice(args.index, 1); return structuredClone(vault) }
      if (command === 'charger_historique' || command === 'charger_corbeille') return []
      if (command === 'generer') return 'Test-Password-123!'
      return command.startsWith('supprimer_') ? structuredClone(vault) : undefined
    }
    window.__TAURI__ = {
      core: { invoke: window.demoVault(invoke) },
      clipboardManager: { writeText: async () => {}, readText: async () => '', clear: async () => {} },
      updater: { check: async () => null }, process: { relaunch: async () => {} }, app: { getVersion: async () => '0.3.0' },
    }
  })
  await page.goto('/')
  await expect(page.locator('#launch-screen')).toHaveCount(0, { timeout: 15000 })
})

test('monte l application React', async ({ page }) => {
  await expect(page.getByTestId('clave-app')).toBeVisible()
})

test('ajoute, modifie et supprime un accès avec le menu', async ({ page }) => {
  await expect(page.locator('#new-access')).toHaveAccessibleName('Ajouter un identifiant')
  await expect(page.locator('#new-access')).toHaveText('Ajouter un identifiant')
  await page.locator('#new-access').click()
  await page.locator('#plateforme').fill('Google')
  await page.locator('#email').fill('nom@gmail.com')
  await page.locator('#mdp').fill('Secret-123!')
  await page.locator('.entry-panel .btn-ajouter').click()
  await expect(page.locator('.entry-summary strong')).toHaveText('Google')

  await page.locator('.entry-more').click()
  await expect(page.locator('#entry-menu')).toHaveClass(/visible/)
  await page.locator('.entry-row').click({ button: 'right' })
  await expect(page.locator('#entry-menu')).toHaveClass(/visible/)
  await page.locator('#entry-menu-edit').click()
  await page.locator('#plateforme').fill('Google Pro')
  await page.locator('.entry-panel .btn-ajouter').click()
  await expect(page.locator('.entry-summary strong')).toHaveText('Google Pro')

  await page.locator('.entry-more').click()
  await page.locator('#entry-menu-delete').click()
  const confirmation = page.getByRole('dialog', { name: 'Supprimer cet accès ?' })
  await expect(confirmation).toBeVisible()
  await expect(confirmation).toContainText('Êtes-vous sûr de vouloir supprimer « Google Pro » ?')
  await confirmation.getByRole('button', { name: 'Annuler' }).click()
  await expect(confirmation).toHaveCount(0)
  await expect(page.locator('.entry-row')).toHaveCount(1)

  await page.locator('.entry-more').click()
  await page.locator('#entry-menu-delete').click()
  await page.locator('#confirm-delete-entry').click()
  await expect(page.locator('.entry-row')).toHaveCount(0)
})

test('demande une confirmation avant de supprimer depuis la fiche', async ({ page }) => {
  await page.locator('#new-access').click()
  await page.locator('#plateforme').fill('Banque')
  await page.locator('#mdp').fill('Secret-123!')
  await page.locator('.entry-panel .btn-ajouter').click()
  await page.locator('.entry-row').click()
  await page.locator('#detail-delete').click()
  const confirmation = page.getByRole('dialog', { name: 'Supprimer cet accès ?' })
  await expect(confirmation).toBeVisible()
  await expect(page.locator('.entry-row')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await expect(confirmation).toHaveCount(0)
  await expect(page.locator('.entry-row')).toHaveCount(1)
})

test('crée une catégorie nommée depuis une fenêtre centrée', async ({ page }) => {
  await page.locator('#add-categorie').click()
  const dialog = page.getByRole('dialog', { name: 'Nouvelle catégorie' })
  await expect(dialog).toBeVisible()
  const box = await dialog.locator('.popup-panel').boundingBox()
  const viewport = page.viewportSize()
  expect(Math.abs(box.x + box.width / 2 - viewport.width / 2)).toBeLessThanOrEqual(2)
  await expect(page.locator('#create-category-input')).toBeFocused()
  await expect(page.locator('#confirm-create-category')).toBeDisabled()
  await page.locator('#create-category-input').fill('Travail')
  await page.keyboard.press('Enter')
  await expect(dialog).toHaveCount(0)
  await expect(page.locator('.categories')).toContainText('Travail')
})

test('suit l heure en mode d apparence automatique', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 11, 14, 12, 0))
  await page.reload()
  await page.locator('#settings-button').click()
  await page.getByRole('button', { name: 'Interface' }).click()
  await page.locator('#toggle-dark-mode').check()
  await expect(page.locator('[data-testid="clave-app"]')).toHaveAttribute('data-theme', 'dark')

  await page.locator('#toggle-auto-theme').check()
  await expect(page.locator('[data-testid="clave-app"]')).toHaveAttribute('data-theme', 'light')
  await expect(page.locator('#toggle-dark-mode')).toBeDisabled()
  expect(await page.evaluate(() => localStorage.getItem('clave-auto-theme'))).toBe('true')

  await page.clock.setFixedTime(new Date(2026, 11, 14, 22, 0))
  await page.reload()
  await expect(page.locator('[data-testid="clave-app"]')).toHaveAttribute('data-theme', 'dark')
})

test('change de réglage et déplace les indicateurs animés', async ({ page }) => {
  await page.locator('#settings-button').click()
  const autoLock = page.getByRole('combobox', { name: 'Délai de verrouillage automatique' })
  await autoLock.click()
  await expect(page.getByRole('listbox', { name: 'Délai de verrouillage automatique' }).getByRole('option')).toHaveCount(5)
  await page.getByRole('option', { name: '10 min' }).click()
  await expect(autoLock).toContainText('10 min')
  expect(await page.evaluate(() => localStorage.getItem('clave-auto-lock-delay'))).toBe('600000')

  const clipboard = page.getByRole('combobox', { name: 'Délai d’effacement du presse-papiers' })
  await clipboard.click()
  await page.getByRole('option', { name: '1 min' }).click()
  await expect(clipboard).toContainText('1 min')
  expect(await page.evaluate(() => localStorage.getItem('clave-clipboard-clear-delay'))).toBe('60000')
  await page.locator('#close-settings').click()
  await page.locator('#settings-button').click()
  await expect(page.getByRole('combobox', { name: 'Délai d’effacement du presse-papiers' })).toContainText('1 min')
  await page.getByRole('button', { name: 'Interface' }).click()
  await expect(page.locator('.settings-nav')).toHaveAttribute('style', /--selected-index: 1/)
  await page.locator('#close-settings').click()
  await page.getByRole('tab', { name: 'Historique' }).click()
  await expect(page.getByRole('tab', { name: 'Historique' })).toHaveAttribute('aria-selected', 'true')
})

test('ferme la recherche Ctrl+K lors d un clic en dehors', async ({ page }) => {
  await page.keyboard.press('Control+K')
  const palette = page.locator('#command-palette')
  await expect(palette).toHaveClass(/visible/)
  await palette.click({ position: { x: 5, y: 5 } })
  await expect(palette).not.toHaveClass(/visible/)
})

test('garde le bouton Créer dans la fenêtre après la création de catégories', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 520 })
  const createButton = page.locator('#add-categorie')

  for (let index = 0; index < 12; index += 1) {
    await createButton.click()
    await page.locator('#create-category-input').fill(`Catégorie ${index + 1}`)
    await page.locator('#confirm-create-category').click()
    await expect(page.locator('#create-category-input')).toHaveCount(0)
  }

  await expect(createButton).toBeVisible()
  const buttonBox = await createButton.boundingBox()
  expect(buttonBox.y + buttonBox.height).toBeLessThanOrEqual(520)
  expect(buttonBox.height).toBeLessThanOrEqual(48)
  expect(await page.evaluate(() => window.scrollY)).toBe(0)
  await expect(page.locator('.categories')).toHaveCSS('overflow-y', 'auto')
})

test('ne crée pas de barre horizontale au survol d une catégorie', async ({ page }) => {
  const categories = page.locator('.categories')
  await page.locator('.categories li').first().hover()
  const dimensions = await categories.evaluate(element => ({
    clientWidth: element.clientWidth,
    scrollWidth: element.scrollWidth,
  }))
  expect(dimensions.scrollWidth).toBe(dimensions.clientWidth)
})

test('hiérarchise les actions sans empiler les grands blocs', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })

  await expect(page.locator('body')).toHaveCSS('font-family', /Geist/)
  await expect(page.locator('.security-summary')).toBeVisible()
  await expect(page.locator('.security-strip')).toHaveCount(0)
  await expect(page.locator('#new-access')).toHaveCSS('border-radius', '12px')

  const mainPaddingTop = await page.locator('.main').evaluate(element => Number.parseFloat(getComputedStyle(element).paddingTop))
  const lockWidth = await page.locator('#lock-now').evaluate(element => element.getBoundingClientRect().width)
  const listGap = await page.locator('#liste-mdp').evaluate(element => Number.parseFloat(getComputedStyle(element).gap))

  expect(mainPaddingTop).toBeLessThanOrEqual(36)
  expect(lockWidth).toBeLessThanOrEqual(44)
  expect(listGap).toBeLessThanOrEqual(10)
})

test('utilise le thème sombre par défaut et permet de repasser en clair', async ({ page }) => {
  await page.addInitScript(() => localStorage.removeItem('clave-dark-mode'))
  await page.reload()
  await expect(page.locator('[data-testid="clave-app"]')).toHaveAttribute('data-theme', 'dark')

  await page.locator('#settings-button').click()
  await page.getByRole('button', { name: 'Interface' }).click()
  await page.locator('#toggle-dark-mode').uncheck()

  await expect(page.locator('[data-testid="clave-app"]')).toHaveAttribute('data-theme', 'light')
  expect(await page.evaluate(() => localStorage.getItem('clave-dark-mode'))).toBe('false')
})

test('active le mode sombre depuis les parametres interface', async ({ page }) => {
  await page.locator('#settings-button').click()
  await page.getByRole('button', { name: 'Interface' }).click()
  await page.locator('#toggle-dark-mode').check()

  await expect(page.locator('[data-testid="clave-app"]')).toHaveAttribute('data-theme', 'dark')
  await expect(page.locator('.settings-page')).toHaveCSS('background-color', 'rgb(10, 13, 12)')
  expect(await page.evaluate(() => localStorage.getItem('clave-dark-mode'))).toBe('true')
})

test('garde le texte du tutoriel import lisible en mode sombre', async ({ page }) => {
  await page.locator('#settings-button').click()
  await page.getByRole('button', { name: 'Interface' }).click()
  await page.locator('#toggle-dark-mode').check()
  await page.getByRole('button', { name: 'Sauvegarde' }).click()

  await expect(page.locator('.import-warning')).toBeVisible()
  await expect(page.locator('.import-warning')).toHaveCSS('color', 'rgb(191, 234, 221)')
})
