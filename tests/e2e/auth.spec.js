import { demoVault } from '../../src/dev/demoVault.js'
import { test, expect } from '@playwright/test'

async function installTauri(page, { biometricFailure = false, rawCancelFailure = false, biometryType = 'WindowsHello', holdBiometric = false } = {}) {
  await page.addInitScript({ content: `window.demoVault = ${demoVault.toString()}` })
  await page.addInitScript(({ biometricFailure, rawCancelFailure, biometryType, holdBiometric }) => {
    // Ces scénarios décrivent le thème clair ; le thème sombre est le défaut de l’app.
    if (localStorage.getItem('clave-dark-mode') === null) localStorage.setItem('clave-dark-mode', 'false')
    const invoke = async (command) => {
      if (command === 'signaler_activite') return undefined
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
      if (command === 'unlock') return { configured: true, unlocked: false, ouverture: 'test' }
      if (command === 'charger') return { Perso: [] }
      return undefined
    }

    window.__TAURI__ = {
      core: { invoke: window.demoVault(invoke) },
      event: { listen: async (name, callback) => {
        if (name === 'system-locked') window.triggerLock = callback
        return () => {}
      } },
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

test('affiche une seule erreur lisible pour un mot de passe refusé et pour decryptionFailed', async ({ page }) => {
  await installTauri(page)
  await page.goto('/')
  await expect(page.getByTestId('biometric-scanner')).toBeVisible()
  await page.evaluate(() => {
    const core = window.__TAURI__.core
    const invoke = core.invoke
    core.invoke = async (command, args) => {
      if (command === 'unlock' && args.password === 'erroné') throw 'Mot de passe incorrect ou fichier altéré.'
      if (command === 'deverrouiller_biometrie') throw '[decryptionFailed] - Failed to decrypt data: Error { code: HRESULT(0xFFFFFFFF), message: "" }'
      return invoke(command, args)
    }
  })

  await page.getByLabel('Mot de passe maître').fill('erroné')
  await page.getByRole('button', { name: 'Déverrouiller', exact: true }).click()
  await expect(page.getByRole('alert')).toHaveText('Mot de passe incorrect.')
  await expect(page.getByText('Mot de passe incorrect.', { exact: true })).toHaveCount(1)
  await expect(page.locator('#master-password')).toHaveValue('')

  await page.getByRole('button', { name: 'Déverrouiller avec Windows Hello' }).click()
  await expect(page.getByTestId('biometric-scanner')).toHaveAttribute('data-state', 'failure')
  await expect(page.getByRole('alert')).toHaveText('Mot de passe incorrect.')
  await expect(page.getByText('Mot de passe incorrect.', { exact: true })).toHaveCount(1)
  await expect(page.locator('body')).not.toContainText(/decryptionFailed|HRESULT|Failed to decrypt/i)
  await page.getByLabel('Mot de passe maître').fill('Secret-123!')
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

for (const dark of [true, false]) {
  test(`la création exige 15 caractères en thème ${dark ? 'sombre' : 'clair'}`, async ({ page }) => {
    await page.addInitScript((dark) => {
      localStorage.setItem('clave-dark-mode', String(dark))
      window.__TAURI__ = { core: { invoke: async (name) =>
        name === 'auth_status' ? { configured: false, unlocked: false } : null } }
    }, dark)
    await page.goto('/')
    await page.getByRole('button', { name: 'Configurer plus tard' }).click()
    const password = page.locator('#master-password')
    const submit = page.getByRole('button', { name: 'Créer le coffre' })
    await expect(password).toHaveAttribute('minlength', '15')
    await password.fill('🔒'.repeat(7))
    await expect(submit).toBeDisabled()
    await password.fill('abcdefgh')
    await expect(submit).toBeDisabled()
    await password.fill('pluie sur l’été')
    await expect(submit).toBeEnabled()
    await expect(page.locator('html')).toHaveAttribute('data-theme', dark ? 'dark' : 'light')
  })
}

test('une ouverture interrompue exige la confirmation du verrouillage natif', async ({ page }) => {
  await installTauri(page)
  await page.goto('/')
  await page.getByLabel('Mot de passe maître').fill('Secret-123!')
  await page.evaluate(() => {
    const original = window.__TAURI__.core.invoke
    window.locks = 0
    window.__TAURI__.core.invoke = async (command, args) => {
      if (command === 'unlock') return { ouverture: 'test' }
      if (command === 'charger') {
        window.ticket = args.ouverture
        throw new Error('Lecture interrompue')
      }
      if (command === 'lock' && ++window.locks === 1) throw new Error('IPC coupé')
      return original(command, args)
    }
  })
  await page.getByRole('button', { name: 'Déverrouiller', exact: true }).click()
  await expect.poll(() => page.evaluate(() => [window.ticket, window.locks])).toEqual(['test', 2])
  await expect(page.getByTestId('vault-workspace')).toHaveCount(0)
})

test('un verrouillage système pendant le chargement invalide la réponse tardive', async ({ page }) => {
  await installTauri(page)
  await page.goto('/')
  await page.getByLabel('Mot de passe maître').fill('Secret-123!')
  await page.evaluate(() => {
    const original = window.__TAURI__.core.invoke
    window.__TAURI__.core.invoke = async (command, args) => {
      if (command === 'charger') return new Promise(resolve => {
        window.completeLoad = () => resolve({ Perso: [] })
      })
      return original(command, args)
    }
  })
  await page.getByRole('button', { name: 'Déverrouiller', exact: true }).click()
  await page.waitForFunction(() => Boolean(window.completeLoad))
  await page.evaluate(() => {
    window.triggerLock()
    window.completeLoad()
  })
  await expect(page.getByLabel('Mot de passe maître')).toHaveValue('')
  await page.getByLabel('Mot de passe maître').fill('Secret-123!')
  await expect(page.getByRole('button', { name: 'Déverrouiller', exact: true })).toBeEnabled()
  await expect(page.getByTestId('vault-workspace')).toHaveCount(0)
})
