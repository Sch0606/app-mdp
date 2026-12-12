import { test, expect } from '@playwright/test'

async function installTauri(page, { biometricFailure = false, rawCancelFailure = false, biometryType = 'WindowsHello', holdBiometric = false } = {}) {
  await page.addInitScript(({ biometricFailure, rawCancelFailure, biometryType, holdBiometric }) => {
    // Ces scénarios décrivent le thème clair ; le thème sombre est le défaut de l’app.
    if (localStorage.getItem('clave-dark-mode') === null) localStorage.setItem('clave-dark-mode', 'false')
    const invoke = async (command) => {
      if (command === 'auth_status') return { configured: true, unlocked: false }
      if (command === 'biometrie_status') {
        return { isAvailable: true, isEnabled: true, biometryType, error: null }
      }
      if (command === 'deverrouiller_biometrie') {
        // holdBiometric : l’appel natif reste en cours jusqu’à ce que le test le libère,
        // pour vérifier l’animation sans dépendre de la vitesse de la machine.
        await new Promise((resolve) => {
          if (holdBiometric) window.__releaseBiometric = resolve
          else setTimeout(resolve, 350)
        })
        if (rawCancelFailure) throw '[Decryption failed - failed to decrypt data: Error { code: HRESULT(0xFFFFFFFF), message: "" }]'
        if (biometricFailure) throw new Error('Authentification annulée.')
        return { configured: true, unlocked: true }
      }
      if (command === 'unlock') return { configured: true, unlocked: true }
      if (command === 'charger') return { Perso: [] }
      return undefined
    }

    window.__TAURI__ = {
      core: { invoke },
      clipboardManager: { writeText: async () => {}, readText: async () => '', clear: async () => {} },
      updater: { check: async () => null },
      process: { relaunch: async () => {} },
      app: { getVersion: async () => '0.3.0' },
    }
  }, { biometricFailure, rawCancelFailure, biometryType, holdBiometric })
}

test('deverrouille le coffre avec le mot de passe', async ({ page }) => {
  await installTauri(page)
  await page.goto('/')

  await expect(page.getByRole('heading', { name: 'Déverrouiller Clave' })).toBeVisible()
  await page.getByLabel('Mot de passe maître').fill('Secret-123!')
  await expect(page.locator('#master-password')).toHaveAttribute('type', 'password')
  await page.getByRole('button', { name: 'Afficher le mot de passe' }).click()
  await expect(page.locator('#master-password')).toHaveAttribute('type', 'text')
  await page.getByRole('button', { name: 'Masquer le mot de passe' }).click()
  await expect(page.locator('#master-password')).toHaveAttribute('type', 'password')
  await page.getByRole('button', { name: 'Déverrouiller', exact: true }).click()

  await expect(page.getByTestId('vault-workspace')).toBeVisible()
})

test('anime le scan biométrique pendant l appel natif', async ({ page }) => {
  await installTauri(page, { holdBiometric: true })
  await page.goto('/')

  const scanner = page.getByTestId('biometric-scanner')
  await expect(scanner).toHaveAttribute('data-state', 'idle')
  await expect(page.getByText('Windows Hello')).toBeVisible()
  await page.getByRole('button', { name: 'Déverrouiller avec Windows Hello' }).click()
  await expect(scanner).toHaveAttribute('data-state', 'scanning')
  await expect(page.getByText('Reconnaissance en cours')).toBeVisible()
  await page.evaluate(() => window.__releaseBiometric())
  // Délai standard (10 s) : seul le déroulé compte ici, pas la vitesse de la machine de CI.
  await expect(page.getByTestId('vault-workspace')).toBeVisible()
})

test('revient au repos après un échec biométrique', async ({ page }) => {
  await installTauri(page, { biometricFailure: true })
  await page.goto('/')

  await page.getByRole('button', { name: 'Déverrouiller avec Windows Hello' }).click()
  await expect(page.getByRole('alert')).toContainText('Authentification annulée.')
  await expect(page.getByTestId('biometric-scanner')).toHaveAttribute('data-state', 'failure')
  await expect(page.getByTestId('biometric-scanner')).toHaveAttribute('data-state', 'idle', { timeout: 2000 })
  await expect(page.getByLabel('Mot de passe maître')).toBeVisible()
})

test('masque le message natif Windows Hello quand l utilisateur annule', async ({ page }) => {
  await installTauri(page, { rawCancelFailure: true })
  await page.goto('/')

  await page.getByRole('button', { name: 'Déverrouiller avec Windows Hello' }).click()
  await expect(page.getByRole('alert')).toContainText('Authentification non confirmée.')
  await expect(page.getByRole('alert')).not.toContainText('Decryption failed')
  await expect(page.getByRole('alert')).not.toContainText('HRESULT')
})

test('identifie Touch ID et conserve le mot de passe comme solution de repli', async ({ page }) => {
  await installTauri(page, { biometricFailure: true, biometryType: 'TouchID' })
  await page.goto('/')

  await page.getByRole('button', { name: 'Déverrouiller avec Touch ID ou le mot de passe du Mac' }).click()
  await expect(page.getByRole('alert')).toContainText('Authentification annulée.')
  await expect(page.getByLabel('Mot de passe maître')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Déverrouiller', exact: true })).toBeVisible()
})

test('propose le mot de passe du Mac sur un Mac sans Touch ID', async ({ page }) => {
  await installTauri(page, { biometryType: 'MacPassword' })
  await page.goto('/')

  await expect(page.getByRole('button', { name: 'Déverrouiller avec le mot de passe du Mac' })).toBeVisible()
  await expect(page.getByLabel('Mot de passe maître')).toBeVisible()
})
