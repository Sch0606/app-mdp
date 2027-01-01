import { chromium, expect, test } from '@playwright/test'
import { resolve } from 'node:path'

test('Chromium conserve les clés de l’extension après migration et changement de code', async () => {
  test.setTimeout(120000)
  const extension = resolve('browser-extension')
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  })
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker')
    const page = await context.newPage()
    await page.goto(new URL('options.html', worker.url()).href)
    const inspect = async () => page.evaluate(async () => {
      const { loadPairing } = await import('./pairing.js')
      const { signing, channel } = await loadPairing()
      const sample = new Uint8Array([0])
      const proof = await crypto.subtle.sign('HMAC', signing, sample)
      const derived = await crypto.subtle.deriveKey({
        name: 'HKDF', hash: 'SHA-256', info: sample, salt: sample,
      }, channel, { name: 'AES-GCM', length: 256 }, false, ['encrypt'])
      return {
        proof: Array.from(new Uint8Array(proof)),
        exportable: signing.extractable || channel.extractable || derived.extractable,
        oldCode: 'pairingToken' in await chrome.storage.local.get('pairingToken'),
      }
    })
    await page.evaluate(() => chrome.storage.local.set({ pairingToken: 'A'.repeat(48) }))
    const original = await inspect()
    expect(original.oldCode).toBe(false)
    expect(original.exportable).toBe(false)
    await page.reload()
    expect(await inspect()).toEqual(original)
    // Aucun appel au serveur de remplissage du profil Windows de l’utilisateur.
    await page.evaluate(() => { chrome.runtime.sendMessage = async () => ({ ok: true }) })
    await page.locator('#token').fill('B'.repeat(48))
    await page.locator('#save').click()
    await expect(page.locator('#status')).toContainText('Extension connectée')
    await expect(page.locator('#token')).toHaveValue('')
    await page.reload()
    const changed = await inspect()
    expect(changed.oldCode).toBe(false)
    expect(changed.exportable).toBe(false)
    expect(changed.proof).not.toEqual(original.proof)
  } finally {
    await context.close()
  }
})
