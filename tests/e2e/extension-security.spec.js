import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'

test('le script de contenu attend la vérification avant toute lecture du mot de passe', async ({ page }) => {
  const core = await readFile('browser-extension/autofill-core.js', 'utf8')
  await page.route('https://clave.test/**', route => route.fulfill({
    contentType: 'text/html',
    body: '<form><input autocomplete="username" value="Alice"><input type="password"><button>Connexion</button></form>',
  }))
  await page.goto('https://clave.test/')
  await page.evaluate(module => {
    document.querySelector('form').onsubmit = event => event.preventDefault()
    window.reads = 0
    window.verified = false
    window.checked = 0
    window.staged = 0
    Object.defineProperty(document.querySelector('[type=password]'), 'value', {
      get() { window.reads++; return 'synthétique' },
    })
    window.chrome ??= {}
    window.chrome.runtime = {
      getURL: () => module,
      sendMessage: async message => {
        if (message.type === 'status') {
          window.checked++
          return { ok: window.verified, data: { enabled: true, unlocked: !window.locked, session: 'test' } }
        }
        if (message.type === 'stage-candidate' && message.session === 'test') window.staged++
        return { ok: false }
      },
    }
  }, 'data:text/javascript;base64,' + Buffer.from(core).toString('base64'))
  await page.addScriptTag({ path: 'browser-extension/content-script.js' })
  const login = page.getByRole('button', { name: 'Connexion' })
  await login.click()
  await expect.poll(() => page.evaluate(() => window.checked)).toBeGreaterThan(0)
  expect(await page.evaluate(() => [window.reads, window.staged])).toEqual([0, 0])
  await page.evaluate(() => { window.verified = true; window.locked = true })
  await login.click()
  await expect(page.locator('[data-clave-save]')).toBeAttached()
  expect(await page.evaluate(() => [window.reads, window.staged])).toEqual([0, 0])
  await page.evaluate(() => { window.locked = false })
  await login.click()
  await expect.poll(() => page.evaluate(() => window.staged)).toBeGreaterThan(0)
})

test('le remplissage attend la vérification d’identité et rien n’est rempli après un refus', async ({ page }) => {
  const core = await readFile('browser-extension/autofill-core.js', 'utf8')
  await page.route('https://clave.test/**', route => route.fulfill({
    contentType: 'text/html',
    body: '<form><input autocomplete="username"><input type="password"><button>Connexion</button></form>',
  }))
  await page.goto('https://clave.test/')
  await page.evaluate(module => {
    // La feuille de l’extension est fermée aux pages : l’ouvrir pour ce test seulement.
    const attach = Element.prototype.attachShadow
    Element.prototype.attachShadow = function (options) { return attach.call(this, { ...options, mode: 'open' }) }
    window.chrome ??= {}
    window.chrome.runtime = {
      getURL: () => module,
      sendMessage: message => {
        if (message.type === 'matches') return Promise.resolve({ ok: true, data: [{ category: 'Perso', index: 0, label: 'Exemple', username: 'lea' }] })
        if (message.type === 'credential') return new Promise(resolve => { window.answer = resolve })
        return Promise.resolve({ ok: false })
      },
    }
  }, 'data:text/javascript;base64,' + Buffer.from(core).toString('base64'))
  await page.addScriptTag({ path: 'browser-extension/content-script.js' })
  const password = page.locator('[type=password]')
  const choose = async () => {
    await expect(async () => {
      await password.click()
      await expect(page.locator('.account')).toBeVisible({ timeout: 500 })
    }).toPass()
    await page.locator('.account').click()
    await expect(page.getByText('Confirmez votre identité')).toBeVisible()
    await expect(password).toHaveValue('')
  }
  await choose()
  await page.evaluate(() => window.answer({ ok: false, error: { code: 'verification_refused', message: 'Vérification annulée.' } }))
  await expect(page.getByText('Identité non vérifiée')).toBeVisible()
  await expect(password).toHaveValue('')
  await choose()
  await page.evaluate(() => window.answer({ ok: true, data: { username: 'lea', password: 'fictif' } }))
  await expect(password).toHaveValue('fictif')
  await expect(page.locator('[autocomplete=username]')).toHaveValue('lea')
})
