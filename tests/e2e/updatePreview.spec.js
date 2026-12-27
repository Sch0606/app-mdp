import { expect, test } from '@playwright/test'
import { createServer } from 'vite'

test('les aperçus fonctionnent dans la démo et à la demande sans installer de version', async ({ page, request }) => {
  test.slow() // Démarrage de Vite et trois chargements à froid sur les runners Windows.
  // Le canal de prévisualisation existe uniquement sur le serveur de développement.
  const server = await createServer({ server: { port: 0, open: false }, logLevel: 'error' })
  try {
    await server.listen()
    const [url] = server.resolvedUrls.local
    const send = async (mode) => {
      const response = await request.post(`${url}__clave/preview`, { headers: { 'X-Clave-Preview': mode } })
      return response.status()
    }
    const offer = page.getByRole('region', { name: 'Mise à jour disponible' })
    const news = page.getByRole('region', { name: 'Nouveautés de Clave' })

    await page.goto(`${url}?demo=maj`)
    await expect(offer).toContainText('0.5.0 (démo)')
    await offer.getByRole('button', { name: 'Plus tard' }).click()
    await expect(offer).toBeHidden()
    await page.goto(`${url}?demo=nouveautes`)
    await expect(news).toContainText('Paramètres › À propos')
    await news.getByRole('button', { name: 'Fermer les nouveautés' }).click()

    await page.goto(`${url}?demo`)
    await expect(page.getByTestId('vault-workspace')).toBeVisible()
    const storedVersion = () => page.evaluate(() => localStorage.getItem('clave-last-version'))
    const before = await storedVersion()
    await page.evaluate(() => {
      window.__TAURI__.process.relaunch = () => { window.restarted = true }
    })
    expect(await send('installation')).toBe(403)
    await expect.poll(() => send('maj')).toBe(204)
    await offer.getByRole('button', { name: 'Installer puis redémarrer' }).click()
    await expect(news).toBeVisible()
    await news.getByRole('button', { name: 'Fermer les nouveautés' }).click()
    expect(await send('nouveautes')).toBe(204)
    await expect(news).toBeVisible()
    expect(await storedVersion()).toBe(before)
    expect(await page.evaluate(() => window.restarted)).toBeUndefined()
    expect(await page.evaluate(() => localStorage.getItem('clave-update-notes'))).toBeNull()
  } finally {
    await page.close()
    await server.close()
  }
})
