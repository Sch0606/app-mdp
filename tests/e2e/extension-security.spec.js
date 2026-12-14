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
