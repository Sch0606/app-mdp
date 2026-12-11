import { test, expect } from '@playwright/test'

// Fenêtre de suggestions du remplissage des applications de bureau (?fenetre=remplissage).
// Elle ne prend jamais le focus : le système peut n’y livrer que l’appui du bouton,
// sans le clic complet. Les scénarios reproduisent ce cas avec un `pointerdown` seul.

const accountSuggestion = {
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
          if (command === 'suggestion_application') return window.__initialSuggestion ?? null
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
    { command: 'remplir_application', args: { category: 'Jeux', index: 2 } },
  ])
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

  await page.evaluate((value) => window.__emit('suggestion-application', value), { ...accountSuggestion, app: 'Bloc-notes', locked: true, accounts: [] })
  await expect(page.getByRole('region', { name: 'Suggestions Clave pour Bloc-notes' })).toBeVisible()
  await expect(page.getByRole('button', { name: /joueur@example\.fr/ })).toHaveCount(0)

  await page.evaluate(() => window.__emit('suggestion-application', null))
  await expect(popup).toHaveCount(0)
})

test('une erreur de remplissage s’affiche dans la fenêtre', async ({ page }) => {
  await page.addInitScript(() => { window.__fillError = 'L’application visée n’est plus au premier plan.' })
  await openPopup(page, accountSuggestion)

  await pressOnly(page.getByRole('button', { name: /joueur@example\.fr/ }))

  await expect(page.getByRole('alert')).toHaveText('L’application visée n’est plus au premier plan.')
})
