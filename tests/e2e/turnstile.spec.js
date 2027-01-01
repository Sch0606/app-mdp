import { readFile } from 'node:fs/promises'
import { test, expect } from '@playwright/test'

// Le pont simule le serveur local et Auth. Le script tiers est remplacé
// dans le cadre isolé, sans soumettre d’identifiants à Cloudflare ou Supabase.
async function open(page, theme) {
  const origin = 'http://127.0.0.1:4173'
  const files = new URL('../../src-tauri/src/cloud/portal/', import.meta.url)
  const requests = []
  await page.addInitScript(() => { delete window.__TAURI__ })
  await page.route('http://localhost:4173/turnstile', async route => {
    const html = await readFile(new URL('turnstile.html', files), 'utf8')
    await route.fulfill({ contentType: 'text/html', body: html
      .replace('SITE_KEY', 'site-fictif').replace('PARENT_ORIGIN', origin) })
  })
  await page.route('http://localhost:4173/turnstile.js', async route => route.fulfill({
    contentType: 'text/javascript', body: await readFile(new URL('turnstile.js', files), 'utf8'),
  }))
  await page.route('https://challenges.cloudflare.com/**', route => route.fulfill({
    contentType: 'text/javascript',
    body: `window.turnstile = { render(node, options) {
      if (options.sitekey !== 'site-fictif') throw Error()
      node.innerHTML = '<button>Valider</button><button>Expirer</button>'
      node.firstChild.onclick = () => options.callback('preuve-' + crypto.randomUUID())
      node.lastChild.onclick = options['expired-callback']
    }}`,
  }))
  await page.route('**/api/**', async route => {
    const request = route.request()
    const key = request.headers()['x-clave-portail']
    if (request.url().endsWith('/ouvrir') && key === 'a'.repeat(64)) {
      return route.fulfill({ json: { ticket: 'b'.repeat(64), turnstile: true } })
    }
    if (key !== 'b'.repeat(64)) return route.fulfill({ status: 403 })
    const body = request.postDataJSON()
    if (body.command === 'statut_cloud') return route.fulfill({ json: 'deconnecte' })
    requests.push(body)
    const status = {
      connecter_cloud: { error: 'Identifiants incorrects.' },
      creer_compte_cloud: 'confirmation',
      demander_recuperation_cloud: 'code_recuperation',
    }
    await route.fulfill({ json: status[body.requete?.command] || { error: 'Commande inattendue.' } })
  })
  await page.goto('/portail/#port=4173&theme=' + theme + '&ticket=' + 'a'.repeat(64))
  await page.getByLabel('Adresse e-mail', { exact: true }).fill('test@example.invalid')
  return requests
}

for (const [command, label, theme] of [
  ['creer_compte_cloud', 'Créer le compte', 'dark'],
  ['connecter_cloud', 'Se connecter', 'light'],
  ['demander_recuperation_cloud', 'Demander un code', 'dark'],
]) {
  test('Turnstile isole le formulaire et attend une preuve pour ' + command, async ({ page }) => {
    if (command === 'demander_recuperation_cloud') await page.setViewportSize({ width: 350, height: 720 })
    const requests = await open(page, theme)
    if (command === 'creer_compte_cloud') await page.getByRole('tab', { name: 'Inscription' }).click()
    if (command === 'demander_recuperation_cloud') await page.getByRole('button', { name: 'Mot de passe Cloud oublié ?' }).click()
    const button = page.getByRole('button', { name: label, exact: true })
    const frame = page.frameLocator('iframe[title="Vérification Cloudflare Turnstile"]')
    async function submit() {
      if (command !== 'demander_recuperation_cloud') await page.locator('#cloud-password').fill('mot de passe factice')
      await button.click()
      await expect(frame.getByRole('button', { name: 'Valider' })).toBeVisible()
    }
    await submit()
    await page.evaluate(() => window.postMessage({ type: 'clave-turnstile', token: 'intrus' }, location.origin))
    await frame.getByRole('button', { name: 'Expirer' }).click()
    await expect(page.getByRole('alert')).toContainText('expirée')
    await submit()
    await page.getByRole('button', { name: 'Annuler la vérification' }).click()
    await expect(page.getByRole('alert')).toContainText('annulée')
    expect(requests).toHaveLength(0)
    await submit()
    await frame.getByRole('button', { name: 'Valider' }).click()
    await expect.poll(() => requests.length).toBe(1)
    expect(requests[0].requete.command).toBe(command)
    expect(requests[0].captchaToken).toMatch(/^preuve-/)
    await expect(page.locator('.portal-captcha')).toHaveCount(0)
    if (command === 'connecter_cloud') {
      await expect(page.getByRole('alert')).toContainText('Identifiants incorrects')
      await submit()
      await frame.getByRole('button', { name: 'Valider' }).click()
      await expect.poll(() => requests.length).toBe(2)
      expect(requests[1].captchaToken).not.toEqual(requests[0].captchaToken)
    } else {
      await expect(page.locator('.cloud-code')).toBeVisible()
    }
  })
}
