import { expect } from '@playwright/test'

// Deux documents distincts. Le portail appelle l’API HTTP, sans __TAURI__.
// Seul le double natif, installé sur la page du coffre, détient l’état du compte.
const owner = new WeakMap()
export const desktop = page => owner.get(page) || page

export async function installPortal(page) {
  await page.addInitScript(() => {
    window.launchPortal = ({ sombre }) => {
      const params = new URLSearchParams({
        theme: sombre ? 'dark' : 'light', port: location.port, ticket: 'a'.repeat(64),
      })
      window.open('/portail/#' + params, '_blank', 'noopener,noreferrer')
    }
  })
  await page.context().route('**/api/**', async route => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    const key = request.headers()['x-clave-portail']
    if (request.method() !== 'POST' || key !== (path === '/api/ouvrir' ? 'a' : 'b').repeat(64)) {
      return route.fulfill({ status: 403 })
    }
    if (path === '/api/ouvrir') return route.fulfill({ json: 'b'.repeat(64) })
    const data = await page.evaluate(async ({ command, ...args }) => {
      try {
        if (command === 'profil_cloud') return { profil: {
          photo: window.profilePhoto?.reference === (window.profileId || 'test') ? window.profilePhoto.photo : null,
          email: window.accountEmail || 'compte@example.invalid' } }
        if (command === 'lister_ordinateurs_cloud') return { ordinateurs: window.computers || { etat: 'inconnu', liste: [] } }
        const result = await window.cloudApi(command, args)
        if (['connecter_cloud', 'confirmer_email_cloud', 'verifier_totp_cloud', 'activer_appareil_cloud',
          'retirer_appareil_cloud', 'desactiver_validation_cloud', 'modifier_mot_de_passe_cloud',
          'deconnecter_cloud'].includes(command) && typeof result === 'string'
          && /^(connecte|deconnecte|effacement)/.test(result)) window.emitCloud?.('compte-cloud', result)
        return result
      } catch (error) {
        return { error: String(error) }
      }
    }, path === '/api/retour' ? { command: 'annuler_verification_cloud' } : request.postDataJSON())
    await route.fulfill({ json: data ?? null })
  })
}

export async function openPortal(page) {
  const app = desktop(page)
  const opened = app.context().waitForEvent('page')
  const entry = app.locator('#cloud-account, .cloud-entry')
  const fromVault = await entry.getAttribute('id') === 'cloud-account'
  await entry.click()
  if (fromVault) {
    await app.getByRole('tab', { name: 'Compte', exact: true }).click()
    await app.locator('#profile-portal').click()
  }
  const web = await opened
  owner.set(web, app)
  await expect(web.locator('.cloud-account')).toBeVisible()
  await expect(web).toHaveURL(/\/portail\/$/)
  expect(await web.evaluate(() => Boolean(window.__TAURI__))).toBe(false)
  await expect(app.locator('#cloud-password, #cloud-email, .cloud-account')).toHaveCount(0)
  return web
}
