import { test, expect } from '@playwright/test'

// Fenêtre de suggestions du remplissage des applications de bureau (?fenetre=remplissage).
// Elle ne prend jamais le focus : le système peut n’y livrer que l’appui du bouton,
// sans le clic complet. Les scénarios reproduisent ce cas avec un `pointerdown` seul.

const accountSuggestion = {
  id: 21,
  app: 'Steam',
  field: 'password',
  locked: false,
  accounts: [{ category: 'Jeux', index: 2, label: 'Steam', username: 'joueur@example.fr' }],
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const listeners = new Map()
    window.__calls = []
    window.__emit = (eventName, payload) => {
      for (const listener of listeners.get(eventName) || []) listener({ event: eventName, payload })
    }
    window.__TAURI__ = {
      core: {
        invoke: async (command, args = {}) => {
          window.__calls.push({ command, args })
          if (command === 'suggestion_application') {
            if (window.__delayInitial) await new Promise((resolve) => { window.__resolveInitial = resolve })
            return window.__initialSuggestion ?? null
          }
          if (command === 'remplir_application' && window.__delayFill) {
            await new Promise((resolve, reject) => { window.__rejectFill = reject })
          }
          if (command === 'remplir_application' && window.__fillError) throw window.__fillError
          return null
        },
      },
      event: {
        listen: async (eventName, handler) => {
          listeners.set(eventName, [...(listeners.get(eventName) || []), handler])
          window.__listening = true
          return () => listeners.set(eventName, (listeners.get(eventName) || []).filter((listener) => listener !== handler))
        },
      },
    }
  })
})

async function openPopup(page, suggestion) {
  await page.addInitScript((value) => { window.__initialSuggestion = value }, suggestion)
  await page.goto('/?fenetre=remplissage')
  await page.waitForFunction(() => window.__listening === true)
}

function pressOnly(locator) {
  return locator.dispatchEvent('pointerdown', { button: 0, isPrimary: true, pointerType: 'mouse' })
}

function callsTo(page, command) {
  return page.evaluate((name) => window.__calls.filter((call) => call.command === name), command)
}

test('un appui sur un compte remplit le champ, même sans clic complet', async ({ page }) => {
  await openPopup(page, accountSuggestion)
  const account = page.getByRole('button', { name: /joueur@example\.fr/ })
  await expect(account).toBeVisible()

  await pressOnly(account)

  await expect.poll(() => callsTo(page, 'remplir_application')).toEqual([
    { command: 'remplir_application', args: { id: 21, category: 'Jeux', index: 2 } },
  ])
})

const epicSuggestion = {
  ...accountSuggestion, app: 'Epic Games', field: 'unverified',
  accounts: [{ category: 'Jeux', index: 4, label: 'Epic Games', username: 'test@example.org' }],
}

test('Epic Games propose séparément l’identifiant et le mot de passe du même compte', async ({ page }) => {
  await page.setViewportSize({ width: 340, height: 150 })
  await openPopup(page, epicSuggestion)
  await expect(page.getByText('Choix manuel', { exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Suggestions Clave pour Epic Games' })).toBeVisible()
  const username = page.getByRole('button', { name: 'Identifiant' })
  const password = page.getByRole('button', { name: 'Mot de passe' })
  await expect(username).toBeInViewport({ ratio: 1 })
  await expect(password).toBeInViewport({ ratio: 1 })
  await page.getByText('test@example.org').click()
  expect(await callsTo(page, 'remplir_application')).toEqual([])
  await username.click()
  await expect(page.getByRole('region')).toHaveCount(0)

  await page.evaluate((value) => window.__emit('suggestion-application', value), { ...epicSuggestion, id: 22 })
  await password.click()
  await expect(page.getByText('La saisie est-elle masquée ?')).toBeVisible()
  expect(await callsTo(page, 'remplir_application')).toEqual([
    { command: 'remplir_application', args: { id: 21, category: 'Jeux', index: 4, choice: 'username' } },
  ])
  const confirm = page.getByRole('button', { name: 'Oui, remplir' })
  await expect(confirm).toBeInViewport({ ratio: 1 })
  await pressOnly(confirm)
  await expect.poll(() => callsTo(page, 'remplir_application')).toEqual([
    { command: 'remplir_application', args: { id: 21, category: 'Jeux', index: 4, choice: 'username' } },
    { command: 'remplir_application', args: { id: 22, category: 'Jeux', index: 4, choice: 'password' } },
  ])
})

test('un double clic, un retour ou un changement de champ ne confirme pas le mot de passe', async ({ page }) => {
  await page.setViewportSize({ width: 340, height: 150 })
  await openPopup(page, epicSuggestion)
  const password = page.getByRole('button', { name: 'Mot de passe' })
  await password.dblclick()
  await expect(password).toBeVisible()
  await password.click()
  await page.getByRole('button', { name: 'Retour' }).click()
  await password.click()
  await expect(page.getByRole('button', { name: 'Oui, remplir' })).toBeVisible()
  await page.evaluate((value) => window.__emit('suggestion-application', value), { ...epicSuggestion, id: 22 })
  await expect(page.getByRole('button', { name: 'Oui, remplir' })).toHaveCount(0)
  await expect(password).toBeVisible()
  expect(await callsTo(page, 'remplir_application')).toEqual([])
})

test('le choix manuel reste lié au bon compte, même sans identifiant', async ({ page }) => {
  await page.setViewportSize({ width: 340, height: 242 })
  await page.addInitScript(() => localStorage.setItem('clave-dark-mode', 'false'))
  await openPopup(page, { ...epicSuggestion, accounts: [
    ...epicSuggestion.accounts,
    { category: 'Jeux', index: 9, label: 'Second accès', username: '' },
  ] })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  const second = page.getByRole('group', { name: /Second accès/ })
  await expect(second.getByRole('button', { name: 'Identifiant' })).toBeDisabled()
  await page.getByRole('group', { name: /test@example/ }).getByRole('button', { name: 'Mot de passe' }).click()
  await second.getByRole('button', { name: 'Mot de passe' }).click()
  await expect(page.getByRole('button', { name: 'Oui, remplir' })).toHaveCount(1)
  await second.getByRole('button', { name: 'Oui, remplir' }).click()
  expect(await callsTo(page, 'remplir_application')).toEqual([
    { command: 'remplir_application', args: { id: 21, category: 'Jeux', index: 9, choice: 'password' } },
  ])
})

test('un lanceur sans compte associé permet d’ouvrir Clave sans rien saisir', async ({ page }) => {
  await openPopup(page, { ...accountSuggestion, app: 'Epic Games', field: 'unverified', accounts: [] })
  await page.getByRole('button', { name: /Aucun accès associé/ }).click()
  await expect.poll(() => callsTo(page, 'ouvrir_clave_depuis_application')).toEqual([
    { command: 'ouvrir_clave_depuis_application', args: { id: 21 } },
  ])
  expect(await callsTo(page, 'remplir_application')).toHaveLength(0)
})

test('un clic complet ne remplit le champ qu’une fois', async ({ page }) => {
  await openPopup(page, accountSuggestion)

  await page.getByRole('button', { name: /joueur@example\.fr/ }).click()

  await expect.poll(async () => (await callsTo(page, 'remplir_application')).length).toBe(1)
  await page.waitForTimeout(150)
  expect(await callsTo(page, 'remplir_application')).toHaveLength(1)
})

test('coffre verrouillé : un appui ouvre Clave', async ({ page }) => {
  await openPopup(page, { ...accountSuggestion, locked: true, accounts: [] })

  await pressOnly(page.getByRole('button', { name: /Clave est verrouillé/ }))

  await expect.poll(async () => (await callsTo(page, 'ouvrir_clave_depuis_application')).length).toBe(1)
})

test('un appui sur la croix ferme les suggestions', async ({ page }) => {
  await openPopup(page, accountSuggestion)

  await pressOnly(page.getByRole('button', { name: 'Fermer les suggestions' }))

  await expect.poll(async () => (await callsTo(page, 'ignorer_application')).length).toBe(1)
})

test('chaque suggestion remplace la précédente, et une suggestion vide efface la fenêtre', async ({ page }) => {
  await openPopup(page, null)
  const popup = page.getByRole('region', { name: /Suggestions Clave/ })
  await expect(popup).toHaveCount(0)

  await page.evaluate((value) => window.__emit('suggestion-application', value), accountSuggestion)
  await expect(page.getByRole('region', { name: 'Suggestions Clave pour Steam' })).toBeVisible()

  await page.evaluate((value) => window.__emit('suggestion-application', value), { ...accountSuggestion, id: 22, app: 'Bloc-notes', locked: true, accounts: [] })
  await expect(page.getByRole('region', { name: 'Suggestions Clave pour Bloc-notes' })).toBeVisible()
  await expect(page.getByRole('button', { name: /joueur@example\.fr/ })).toHaveCount(0)

  await page.evaluate(() => window.__emit('suggestion-application', null))
  await expect(popup).toHaveCount(0)
})

test('une erreur de remplissage s’affiche dans la fenêtre', async ({ page }) => {
  await page.setViewportSize({ width: 340, height: 114 })
  await page.addInitScript(() => { window.__fillError = 'L’application visée n’est plus au premier plan.' })
  await openPopup(page, accountSuggestion)

  await pressOnly(page.getByRole('button', { name: /joueur@example\.fr/ }))

  await expect(page.getByRole('alert')).toHaveText('L’application visée n’est plus au premier plan.')
  await expect(page.getByRole('alert')).toBeInViewport({ ratio: 1 })
  await page.evaluate(() => { window.__fillError = null })
  await page.getByRole('button', { name: 'Revoir les suggestions' }).click()
  await page.getByRole('button', { name: /joueur@example/ }).click()
  await expect(page.getByRole('region')).toHaveCount(0)
  expect(await callsTo(page, 'remplir_application')).toHaveLength(2)
})

test('une réponse initiale tardive ne remplace jamais le champ actif', async ({ page }) => {
  await page.addInitScript(() => { window.__delayInitial = true })
  await openPopup(page, accountSuggestion)
  await page.waitForFunction(() => window.__resolveInitial !== undefined)
  await page.evaluate((value) => {
    window.__emit('suggestion-application', value)
    window.__resolveInitial()
  }, { ...accountSuggestion, id: 22, field: 'username' })
  await expect(page.getByText('Identifiant', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: /joueur@example/ }).click()
  expect(await callsTo(page, 'remplir_application')).toEqual([
    { command: 'remplir_application', args: { id: 22, category: 'Jeux', index: 2 } },
  ])
})

test('un remplissage en cours bloque les doublons et son erreur reste liée au champ', async ({ page }) => {
  await page.addInitScript(() => { window.__delayFill = true })
  await openPopup(page, accountSuggestion)
  const account = page.getByRole('button', { name: /joueur@example/ })
  await pressOnly(account)
  await expect(account).toBeDisabled()
  await pressOnly(account)
  expect(await callsTo(page, 'remplir_application')).toHaveLength(1)
  await page.evaluate((value) => {
    window.__emit('suggestion-application', value)
    window.__rejectFill('Ancienne erreur')
  }, { ...accountSuggestion, id: 23, field: 'username' })
  await expect(account).toBeEnabled()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page.getByRole('button', { name: 'Fermer les suggestions' }).click()
  expect(await callsTo(page, 'ignorer_application')).toEqual([{ command: 'ignorer_application', args: { id: 23 } }])
})

test('fermer annule aussi une demande en attente', async ({ page }) => {
  await page.addInitScript(() => { window.__delayFill = true })
  await openPopup(page, accountSuggestion)
  await pressOnly(page.getByRole('button', { name: /joueur@example/ }))
  await page.getByRole('button', { name: 'Fermer les suggestions' }).click()
  await expect(page.getByRole('region')).toHaveCount(0)
  await page.evaluate(() => window.__rejectFill('Action annulée'))
  await expect(page.getByRole('alert')).toHaveCount(0)
  expect(await callsTo(page, 'ignorer_application')).toEqual([{ command: 'ignorer_application', args: { id: 21 } }])
})

test('la liste reste accessible dans les deux thèmes et après quatre comptes', async ({ page }) => {
  await page.setViewportSize({ width: 340, height: 282 })
  const accounts = Array.from({ length: 7 }, (_, index) => ({
    category: 'Jeux personnels', index, label: 'Steam — compte de démonstration', username: `joueur${index}@example.fr`,
  }))
  await openPopup(page, { ...accountSuggestion, accounts })
  const list = page.getByRole('list')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await expect(page.getByText('Mot de passe', { exact: true })).toBeVisible()
  await expect(list).toHaveCSS('height', '224px')
  await expect(page.getByRole('button', { name: /joueur4@/ })).not.toBeInViewport()
  await page.evaluate(() => {
    localStorage.setItem('clave-dark-mode', 'false')
    window.dispatchEvent(new Event('storage'))
  })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  const last = page.getByRole('button', { name: /joueur6@/ })
  await last.scrollIntoViewIfNeeded()
  await expect(last).toBeInViewport({ ratio: 1 })
  await last.click()
  expect(await callsTo(page, 'remplir_application')).toEqual([
    { command: 'remplir_application', args: { id: 21, category: 'Jeux personnels', index: 6 } },
  ])
})
