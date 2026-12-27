import { test, expect } from '@playwright/test'
import { demoVault } from '../../src/dev/demoVault.js'

// Évite le rendu WebGL continu du fond pendant les parcours du compte sur le runner Windows.
test.use({ contextOptions: { reducedMotion: 'reduce' } })

async function start(page, { dark = true, configured = true, offline = false, enabled = true, initial = 'deconnecte', available = true, expectedPassword = 'compte-fictif', weak = false } = {}) {
  // Aucun accès externe, même si une requête directe est ajoutée dans l’interface.
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1'
    ? route.continue() : route.abort())
  await page.addInitScript({ content: `window.demoVault = ${demoVault.toString()}` })
  await page.addInitScript(({ dark, configured, offline, enabled, initial, available, expectedPassword, weak }) => {
    localStorage.setItem('clave-dark-mode', String(dark))
    let cloud = enabled ? initial : 'non_configure'
    const connected = available ? 'connecte_persistant' : 'connecte_temporaire'
    // Horloge et politique de test locales. Le quota réel reste côté Supabase.
    const accounts = new Map()
    const limited = 'Trop de tentatives. Patientez avant de réessayer.'
    let attempts = []
    let issued = 0
    window.offline = offline
    window.mailUnavailable = false
    window.expireCloudSession = () => { cloud = 'expire' }
    window.calls = []
    window.operations = []
    window.outcomes = []
    const invoke = async (command, args) => {
      window.calls.push({ command, fields: Object.keys(args), leaked: JSON.stringify(args).includes('maitre-local') })
      if (window.offline && ['creer_compte_cloud', 'renvoyer_code_cloud', 'confirmer_email_cloud', 'connecter_cloud'].includes(command)) {
        throw 'Compte inaccessible.'
      }
      const account = accounts.get(args.email)
      switch (command) {
        case 'auth_status': return { configured, unlocked: false, recovery_configured: true }
        case 'statut_cloud': return args.synchronisation && cloud.startsWith('connecte')
          ? window.syncStatus || 'facteur_requis' : cloud
        case 'gerer_ordinateurs_cloud': {
          window.operations.push(args.operation)
          if (args.operation.valider_association && args.operation.valider_association.code !== '000042') {
            throw 'Code d’application incorrect ou expiré.'
          }
          return { coffre: structuredClone(window.outcomes.shift()) }
        }
        case 'creer_compte_cloud':
        case 'renvoyer_code_cloud': {
          if (account?.confirmed || (!account && command === 'renvoyer_code_cloud')) return 'confirmation'
          if (account && Date.now() < account.nextSend) throw limited
          if (window.mailUnavailable) throw 'Compte inaccessible. Vérifiez votre connexion ou réessayez plus tard.'
          if (command === 'creer_compte_cloud' && args.motDePasseCloud !== expectedPassword) throw 'Identifiants incorrects.'
          const code = ['000042', '123456', '000000'][issued++]
          if (!code) throw 'Émission inattendue dans la simulation.'
          accounts.set(args.email, { code, expiresAt: Date.now() + 3_600_000, nextSend: Date.now() + 60_000 })
          return 'confirmation'
        }
        case 'confirmer_email_cloud': {
          attempts = attempts.filter(time => Date.now() - time < 300_000)
          if (attempts.length >= 30) throw limited
          attempts.push(Date.now())
          if (!account?.code || args.code !== account.code || Date.now() >= account.expiresAt) {
            throw 'Code incorrect, expiré ou déjà utilisé.'
          }
          accounts.set(args.email, { confirmed: true })
          cloud = connected
          return cloud
        }
        case 'connecter_cloud':
          if (args.motDePasseCloud !== expectedPassword) throw 'Identifiants incorrects.'
          if (account && !account.confirmed) return 'confirmation'
          cloud = weak ? 'connecte_a_renforcer' : connected
          return cloud
        case 'deconnecter_cloud':
          cloud = 'deconnecte'
          return cloud
        case 'unlock': return { ouverture: 'test' }
        case 'setup_master_password': return { ouverture: 'test', recoveryKey: 'kit-fictif' }
        case 'charger': return window.categories || { Perso: [] }
        case 'lock': return { configured, unlocked: false }
        default: return undefined
      }
    }
    const listeners = new Map()
    window.emitCloud = (name, payload) => listeners.get(name)?.({ payload })
    window.__TAURI__ = { core: { invoke: window.demoVault(invoke) }, updater: { check: async () => null },
      event: { listen: async (name, handler) => {
        listeners.set(name, handler)
        return () => { if (listeners.get(name) === handler) listeners.delete(name) }
      } } }
  }, { dark, configured, offline, enabled, initial, available, expectedPassword, weak })
  await page.goto('/')
  await expect(page.locator('#master-password')).toBeVisible()
  expect(await page.evaluate(() => window.calls.some(({ command }) => command.endsWith('_cloud')))).toBe(false)
}

const button = (page, name) => page.getByRole('button', { name, exact: true })

const comparison = 'aabbccdd 00112233 44556677 8899aabb ccddeeff 22334455 66778899 aabbccdd'
const stage = (phase, code = null) => ({ etat: 'association', liaison: { phase, code } })
const complete = { actif: true, etat: 'termine', disponible: true }
async function connectToVault(page, dark, outcomes) {
  await start(page, { dark })
  await page.evaluate(replies => {
    window.syncStatus = 'pret'
    window.outcomes = replies
    window.categories = { Perso: [{ plateforme: 'Accès local', email: 'local@example.invalid', mdp: 'valeur fictive' }] }
  }, outcomes)
  await button(page, 'Compte Cloud').click()
  await fill(page)
  await button(page, 'Se connecter').click()
  await expect(page.locator('#master-password')).toBeVisible()
  await expect(page.getByText(/synchronis/i)).toHaveCount(0)
  await expect(button(page, 'Ouvrir et synchroniser')).toHaveCount(0)
  expect(await page.evaluate(() => window.operations)).toEqual([])
  await unlock(page)
}

async function unlock(page) {
  await page.locator('#master-password').fill('maitre-local')
  await button(page, 'Déverrouiller').click()
  await expect(page.getByTestId('vault-workspace')).toBeVisible()
}

for (const dark of [true, false]) {
  test('la connexion associe le second ordinateur sans fichier en thème ' + (dark ? 'sombre' : 'clair'), async ({ page }) => {
    await connectToVault(page, dark, [{ etat: 'recherche' }, stage('demande'), stage('confirmer', comparison),
      stage('attente', comparison), complete])
    await expect(page.getByText('Recherche du coffre')).toBeVisible()
    await expect(button(page, 'Perso, 1 accès')).toBeVisible()
    await expect(page.locator('.cloud-comparison span')).toHaveText(comparison.split(' '))
    expect(await page.evaluate(() => window.operations)).toEqual(['connecter', { association: 'chercher' }, { association: 'suivre' }])
    await button(page, 'Les codes sont identiques').click()
    await expect(page.getByText('En attente de votre accord')).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Coffre synchronisé' })).toBeVisible()
    await page.evaluate(() => {
      window.categories.Travail = [{ plateforme: 'Accès distant', email: 'distant@example.invalid', mdp: 'autre valeur fictive' }]
      window.emitCloud('vault-changed', 'cloud')
    })
    await expect(button(page, 'Travail, 1 accès')).toBeVisible()
    await expect(button(page, 'Perso, 1 accès')).toBeVisible()
    expect(await page.evaluate(() => window.operations.slice(-2))).toEqual([{ association: { rejoindre: comparison } }, { association: 'suivre' }])
    expect(await page.evaluate(() => window.calls.filter(c => c.leaked).map(c => c.command))).toEqual(['unlock'])
  })
}

test('le premier ordinateur attend un accord explicite même après le signal privé', async ({ page }) => {
  await connectToVault(page, true, [{ ...complete, admin: true }, stage('offre'), stage('defi', comparison),
    stage('comparer', comparison), { etat: 'accepte', actif: true, admin: true }])
  await expect.poll(() => page.evaluate(() => window.operations)).toEqual(['connecter'])
  await expect(page.locator('#cloud-pairing-title')).toHaveCount(0)
  await page.evaluate(() => window.emitCloud('demande-association'))
  await expect(page.getByText('Vérifiez le second ordinateur')).toBeVisible()
  await page.evaluate(() => window.emitCloud('rapport-cloud', { actif: true, etat: 'termine', admin: true }))
  await expect(page.locator('.cloud-comparison span')).toHaveText(comparison.split(' '))
  await button(page, 'Autoriser cet ordinateur').click()
  await expect(page.getByText('Ordinateur autorisé')).toBeVisible()
  expect(await page.evaluate(() => window.operations)).toEqual(['connecter', { association: 'offrir' },
    { association: 'suivre' }, { association: 'suivre' }, { association: { autoriser: comparison } }])
})

test('le verrouillage interrompt la recherche et retire le code', async ({ page }) => {
  await connectToVault(page, false, [stage('confirmer', comparison)])
  await expect(page.locator('#task-slot .cloud-comparison')).toBeVisible()
  await button(page, 'Verrouiller le coffre').first().click()
  await expect(page.locator('#master-password')).toBeVisible()
  await expect(page.locator('.cloud-comparison')).toHaveCount(0)
  await page.evaluate(() => window.emitCloud('demande-association'))
  expect(await page.evaluate(() => window.operations)).toEqual(['connecter'])
})

test('la déconnexion avant ouverture conserve un déverrouillage local sans envoi', async ({ page }) => {
  await start(page, { initial: 'connecte' })
  await page.evaluate(() => { window.syncStatus = 'pret' })
  await button(page, 'Compte Cloud').click()
  await expect(page.getByText('Compte Cloud connecté')).toBeVisible()
  await expect(page.getByText(/synchronis/i)).toHaveCount(0)
  await button(page, 'Se déconnecter sur cet appareil').click()
  await expect(page.getByLabel('Mot de passe Cloud')).toBeVisible()
  await button(page, 'Retour au coffre local').click()
  await unlock(page)
  expect(await page.evaluate(() => window.operations)).toEqual([])
})

test('une session mémorisée démarre sans passer par l’écran du compte', async ({ page }) => {
  await start(page, { initial: 'connecte_persistant' })
  await page.evaluate(reply => {
    window.syncStatus = 'pret'
    window.outcomes = [reply]
  }, complete)
  await unlock(page)
  await expect.poll(() => page.evaluate(() => window.operations)).toEqual(['connecter'])
  await expect(page.locator('#cloud-pairing-title')).toHaveCount(0)
  await button(page, 'Verrouiller le coffre').first().click()
  await expect(page.locator('#master-password')).toBeVisible()
  await page.evaluate(() => { window.syncStatus = 'actif' })
  await unlock(page)
  await expect.poll(() => callsTo(page, 'statut_cloud')).toBe(2)
  expect(await page.evaluate(() => window.operations)).toEqual(['connecter'])
})

test('un coffre déjà lié reste silencieux avant l’ouverture', async ({ page }) => {
  await start(page, { initial: 'connecte' })
  await page.evaluate(() => { window.syncStatus = 'actif' })
  await button(page, 'Compte Cloud').click()
  await expect(page.getByText('Compte Cloud connecté')).toBeVisible()
  await expect(page.getByText(/synchronis/i)).toHaveCount(0)
  await button(page, 'Revenir au coffre').click()
  await expect(page.locator('#master-password')).toBeVisible()
  await expect(page.getByText(/synchronis/i)).toHaveCount(0)
  expect(await page.evaluate(() => window.operations)).toEqual([])
})

test('la première synchronisation reprend au retour du réseau sans nouvelle action', async ({ page }) => {
  await connectToVault(page, true, [{ etat: 'hors_ligne', actif: false, disponible: true }, complete])
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect.poll(() => page.evaluate(() => window.operations)).toEqual(['connecter', 'connecter'])
  await expect(page.locator('#cloud-pairing-title')).toHaveCount(0)
})

for (const dark of [true, false]) {
  test('le Mac peut choisir le trousseau de session ' + (dark ? 'au déverrouillage' : 'depuis Sauvegarde'), async ({ page }) => {
    const choice = 'Utiliser le trousseau de session'
    await connectToVault(page, dark, [
      { etat: 'trousseau_mac', actif: false, disponible: true },
      stage('confirmer', comparison), complete,
    ])
    await expect(button(page, choice)).toBeEnabled()
    await expect(page.getByText(/La demande expire après cinq minutes/)).toHaveCount(0)
    if (!dark) {
      await button(page, 'Plus tard').click()
      await page.locator('#settings-button').click()
      await button(page, 'Sauvegarde').click()
      await expect(page.getByText(/Synchronisation désactivée/)).toHaveCount(0)
      await expect(button(page, 'Synchroniser ce coffre')).toHaveCount(0)
    }
    expect(await page.evaluate(() => window.operations)).toEqual(['connecter'])
    await button(page, choice).click()
    await expect(page.locator('.cloud-comparison span')).toHaveText(comparison.split(' '))
    await button(page, 'Les codes sont identiques').click()
    await expect(page.getByRole('heading', { name: 'Coffre synchronisé' })).toBeVisible()
    expect(await page.evaluate(() => window.operations)).toEqual([
      'connecter', 'connecter_avec_trousseau', { association: { rejoindre: comparison } },
    ])
  })
}

test('un trousseau verrouillé permet de réessayer sans changer de trousseau', async ({ page }) => {
  await connectToVault(page, true, [{ etat: 'trousseau', actif: false, disponible: true }, complete])
  await expect(page.getByText(/Déverrouillez-le et autorisez Clave/)).toBeVisible()
  await expect(button(page, 'Utiliser le trousseau de session')).toHaveCount(0)
  await button(page, 'Réessayer').click()
  await expect(page.locator('#cloud-pairing-title')).toHaveCount(0)
  expect(await page.evaluate(() => window.operations)).toEqual(['connecter', 'connecter'])
})

test('une pause volontaire reste en vigueur après le déverrouillage', async ({ page }) => {
  await start(page, { initial: 'connecte_persistant' })
  await page.evaluate(() => { window.syncStatus = 'suspendu' })
  await button(page, 'Compte Cloud').click()
  await expect(page.getByText(/Synchronisation en pause/)).toBeVisible()
  await button(page, 'Revenir au coffre').click()
  await unlock(page)
  await page.locator('#settings-button').click()
  await button(page, 'Sauvegarde').click()
  await expect(button(page, 'Reprendre la synchronisation')).toBeEnabled()
  expect(await page.evaluate(() => window.operations)).toEqual([])
  await page.evaluate(reply => { window.outcomes = [reply] }, complete)
  await button(page, 'Reprendre la synchronisation').click()
  await expect(page.getByText('Synchronisation terminée.')).toBeVisible()
  expect(await page.evaluate(() => window.operations)).toEqual(['reactiver'])
})

test('le coffre local reste accessible si une fusion est impossible', async ({ page }) => {
  await connectToVault(page, false, [{ etat: 'incompatible' }])
  await expect(page.getByText(/Vos accès locaux sont conservés/)).toBeVisible()
  await button(page, 'Retour au coffre').click()
  await expect(button(page, 'Perso, 1 accès')).toBeVisible()
  expect(await page.evaluate(() => window.operations)).toEqual(['connecter'])
})

test('sur un ordinateur neuf, le kit local précède la demande d’accès', async ({ page }) => {
  await start(page, { configured: false })
  await page.evaluate(() => {
    window.syncStatus = 'pret'
    window.outcomes = [{ etat: 'recherche' }]
  })
  await button(page, 'Compte Cloud').click()
  await fill(page)
  await button(page, 'Se connecter').click()
  await expect(page.getByText('Protéger cet ordinateur')).toBeVisible()
  await page.locator('#master-password').fill('Nouveau-Secret-1')
  await button(page, 'Créer le coffre').click()
  await expect(page.locator('#recovery-key-value')).toBeVisible()
  expect(await page.evaluate(() => window.operations)).toEqual([])
  await page.locator('#recovery-kit-saved').check()
  await page.locator('#confirm-recovery-kit').click()
  await expect(page.getByText('Recherche du coffre')).toBeVisible()
  expect(await page.evaluate(() => window.operations)).toEqual(['connecter'])
})
async function fill(page, email = 'compte@example.invalid') {
  await page.getByLabel('Adresse e-mail').fill(email)
  await page.getByLabel('Mot de passe Cloud').fill('compte-fictif')
}

async function register(page, { freeze, ...options } = {}) {
  if (freeze) await page.clock.install({ time: new Date('2026-01-01T10:00:00Z') })
  await start(page, options)
  await button(page, 'Compte Cloud').click()
  await button(page, 'Créer un compte Cloud').click()
  await fill(page)
  if (freeze) await page.clock.pauseAt(new Date('2026-01-01T10:01:00Z'))
  await button(page, 'Créer le compte').click()
  await expect(page.getByLabel('Code de confirmation')).toBeVisible()
}

async function verify(page, value) {
  await page.getByLabel('Code de confirmation').fill(value)
  await button(page, 'Confirmer le code').click()
}

const callsTo = (page, name) => page.evaluate(name => window.calls.filter(c => c.command === name).length, name)

test('l’inscription mesure les caractères Unicode et les octets avant le pont natif, sans troncature', async ({ page }) => {
  const expectedPassword = '  ' + '🔐'.repeat(10) + '  '
  await start(page, { expectedPassword })
  await button(page, 'Compte Cloud').click()
  await button(page, 'Créer un compte Cloud').click()
  await fill(page)
  const field = page.getByLabel('Mot de passe Cloud')
  for (const [value, message] of [
    ['🔐'.repeat(11), '12 caractères'],
    [' '.repeat(12), '12 caractères'],
    ['界'.repeat(25), '72 octets'],
    ['a'.repeat(73), '72 octets'],
  ]) {
    await field.fill(value)
    await button(page, 'Créer le compte').click()
    await expect(page.getByRole('alert')).toContainText(message)
    await expect(field).toBeFocused()
  }
  expect(await callsTo(page, 'creer_compte_cloud')).toBe(0)
  await field.fill(expectedPassword)
  await button(page, 'Créer le compte').click()
  await expect(page.getByLabel('Code de confirmation')).toBeVisible()
  expect(await callsTo(page, 'creer_compte_cloud')).toBe(1)
})

test('coller plusieurs lignes ne soumet jamais un mot de passe transformé', async ({ page }) => {
  await start(page)
  await button(page, 'Compte Cloud').click()
  await fill(page)
  const field = page.getByLabel('Mot de passe Cloud')
  const cancelled = await field.evaluate(input => {
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', 'première ligne\r\nseconde ligne')
    return !input.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }))
  })
  expect(cancelled).toBe(true)
  await expect(field).toHaveValue('')
  await expect(page.getByRole('alert')).toContainText('saut de ligne')
  await button(page, 'Se connecter').click()
  expect(await callsTo(page, 'connecter_cloud')).toBe(0)
})

test('un ancien compte peut se connecter malgré un avertissement de robustesse', async ({ page }) => {
  const expectedPassword = ' ancien '
  await start(page, { expectedPassword, weak: true, dark: false })
  await button(page, 'Compte Cloud').click()
  await fill(page)
  await page.getByLabel('Mot de passe Cloud').fill(expectedPassword)
  await button(page, 'Se connecter').click()
  await expect(page.getByText('Compte Cloud connecté')).toBeVisible()
  await expect(page.getByText(/renforcer votre mot de passe Cloud/)).toBeVisible()
  await expect(button(page, 'Rester connecté sur cet appareil')).toHaveCount(0)
  await button(page, 'Se déconnecter sur cet appareil').click()
  await expect(page.getByLabel('Mot de passe Cloud')).toHaveValue('')
  expect(await callsTo(page, 'creer_compte_cloud')).toBe(0)
  expect(await callsTo(page, 'unlock')).toBe(0)
})

test('inscription et confirmation avant la création du coffre local', async ({ page }) => {
  await page.clock.install()
  await register(page, { configured: false, dark: false })
  const resend = button(page, 'Renvoyer le code')
  await expect(resend).toBeDisabled()
  await page.clock.fastForward(61_000)
  await expect(resend).toBeEnabled()
  await page.getByLabel('Code de confirmation').fill('000042')
  await resend.click()
  await expect(resend).toBeDisabled()
  await expect(page.getByLabel('Code de confirmation')).toHaveValue('')
  await expect(page.getByRole('main').getByRole('status')).toContainText('nouveau code')
  await page.getByLabel('Code de confirmation').fill('000042')
  await button(page, 'Confirmer le code').click()
  await expect(page.getByRole('alert')).toContainText('Code incorrect')
  await page.getByLabel('Code de confirmation').fill('012345')
  await button(page, 'Confirmer le code').click()
  await expect(page.getByRole('alert')).toContainText('Code incorrect')
  await expect(page.getByLabel('Code de confirmation')).toHaveValue('')
  await page.getByLabel('Code de confirmation').fill('123456')
  await button(page, 'Confirmer le code').click()
  await expect(page.getByRole('heading', { name: 'Compte Cloud connecté' })).toBeVisible()
  await button(page, 'Revenir au coffre').click()
  await expect(page.getByRole('heading', { name: 'Créer votre coffre' })).toBeVisible()
  expect(await page.evaluate(() => window.calls.some(c => ['charger', 'unlock', 'setup_master_password'].includes(c.command)))).toBe(false)
  expect(await page.evaluate(() => window.calls.filter(c => c.command === 'renvoyer_code_cloud').length)).toBe(1)
})

test('seuls six chiffres passent le pont IPC, sans troncature ni perte des zéros', async ({ page }) => {
  await register(page)
  const code = page.getByLabel('Code de confirmation')
  for (const invalid of ['', '00004', '0000429', '00004200', '00x042', '１２３４５６', '00-042']) {
    await code.fill(invalid)
    await button(page, 'Confirmer le code').click()
    await expect(page.getByRole('alert')).toContainText('6 chiffres')
  }
  expect(await page.evaluate(() => window.calls.some(c => c.command === 'confirmer_email_cloud'))).toBe(false)
  await code.fill('000042')
  await code.press('Enter')
  await expect(page.getByRole('heading', { name: 'Compte Cloud connecté' })).toBeVisible()
  expect(await page.evaluate(() => window.calls.filter(c => c.command === 'confirmer_email_cloud').length)).toBe(1)
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain('000042')
})

test('le code reste utilisable juste avant une heure', async ({ page }) => {
  await register(page, { freeze: true })
  await page.clock.fastForward(3_599_999)
  await verify(page, '000042')
  await expect(page.getByText('Coffre local fermé')).toBeVisible()
})

test('à une heure le code expire, le coffre reste fermé et le renvoi fonctionne', async ({ page }) => {
  await register(page, { freeze: true })
  await page.clock.fastForward(3_600_000)
  const code = page.getByLabel('Code de confirmation')
  await code.fill('000042')
  await button(page, 'Confirmer le code').click()
  await expect(page.getByRole('alert')).toContainText('expiré')
  await expect(code).toHaveValue('')
  await button(page, 'Renvoyer le code').click()
  await code.fill('123 456')
  await expect(code).toHaveValue('123456')
  await button(page, 'Confirmer le code').click()
  await expect(page.getByText('Coffre local fermé')).toBeVisible()
})

test('deux renvois espacés de 60 s remplacent le code à chaque fois', async ({ page }) => {
  await register(page, { freeze: true })
  const resend = button(page, 'Renvoyer le code')
  for (const [index, previous] of ['000042', '123456'].entries()) {
    await page.clock.fastForward(59_000)
    await page.clock.fastForward(999)
    await expect(resend).toBeDisabled()
    expect(await callsTo(page, 'renvoyer_code_cloud')).toBe(index)
    await page.clock.fastForward(1)
    await expect(resend).toBeEnabled()
    await resend.click()
    await expect(resend).toBeDisabled()
    await verify(page, previous)
    await expect(page.getByRole('alert')).toContainText('Code incorrect')
  }
  await verify(page, '000000')
  await expect(page.getByText('Coffre local fermé')).toBeVisible()
  expect(await callsTo(page, 'renvoyer_code_cloud')).toBe(2)
})

test('revenir du coffre et se reconnecter avant confirmation conserve le délai de renvoi', async ({ page }) => {
  await page.clock.install()
  await register(page)
  await page.clock.fastForward(30_000)
  await button(page, 'Retour au coffre local').click()
  await button(page, 'Compte Cloud').click()
  await fill(page)
  await button(page, 'Se connecter').click()
  const resend = button(page, 'Renvoyer le code')
  await expect(resend).toBeDisabled({ timeout: 1500 })
  await page.clock.fastForward(31_000)
  await expect(resend).toBeEnabled()
  expect(await callsTo(page, 'renvoyer_code_cloud')).toBe(0)
  await verify(page, '000042')
  await expect(page.getByText('Coffre local fermé')).toBeVisible()
})

test('chaque adresse conserve sa propre échéance et son propre code', async ({ page }) => {
  await register(page, { freeze: true })
  await page.clock.fastForward(30_000)
  await button(page, 'J’ai déjà un compte').click()
  await button(page, 'Créer un compte Cloud').click()
  await fill(page, 'autre@example.invalid')
  await button(page, 'Créer le compte').click()
  await verify(page, '000042')
  await expect(page.getByRole('alert')).toContainText('Code incorrect')
  await page.clock.fastForward(30_000)
  await expect(button(page, 'Renvoyer le code')).toBeDisabled()
  await button(page, 'J’ai déjà un compte').click()
  await fill(page)
  await button(page, 'Se connecter').click()
  await expect(button(page, 'Renvoyer le code')).toBeEnabled({ timeout: 1500 })
  await verify(page, '000042')
  await expect(page.getByText('Coffre local fermé')).toBeVisible()
})

test('le quota simulé refuse même le bon code puis autorise une tentative manuelle', async ({ page }) => {
  test.slow() // 32 soumissions réelles du formulaire sous horloge simulée.
  await register(page, { freeze: true })
  const alert = page.getByRole('alert')
  for (let attempt = 0; attempt < 30; attempt++) {
    await verify(page, '999999')
    await expect(alert).toContainText('Code incorrect')
    expect(await callsTo(page, 'confirmer_email_cloud')).toBe(attempt + 1)
  }
  await verify(page, '000042')
  await expect(alert).toContainText('Trop de tentatives')
  await expect(page.getByLabel('Code de confirmation')).toHaveValue('')
  await page.clock.fastForward(300_000)
  expect(await callsTo(page, 'confirmer_email_cloud')).toBe(31)
  await expect(page.getByText('Coffre local fermé')).toHaveCount(0)
  await verify(page, '000042')
  await expect(page.getByText('Coffre local fermé')).toBeVisible()
  expect(await callsTo(page, 'confirmer_email_cloud')).toBe(32)
  expect(await callsTo(page, 'unlock')).toBe(0)
})

test('les pannes avant émission, renvoi et confirmation ne créent pas de session', async ({ page }) => {
  await page.clock.install()
  await start(page, { offline: true })
  await button(page, 'Compte Cloud').click()
  await button(page, 'Créer un compte Cloud').click()
  await fill(page)
  await button(page, 'Créer le compte').click()
  await expect(page.getByRole('alert')).toHaveText('Compte inaccessible.')
  await expect(page.getByLabel('Mot de passe Cloud')).toHaveValue('')
  await expect(page.getByLabel('Code de confirmation')).toHaveCount(0)
  await page.evaluate(() => { window.offline = false })
  await fill(page)
  await button(page, 'Créer le compte').click()
  await expect(page.getByLabel('Code de confirmation')).toBeVisible()
  await page.clock.fastForward(61_000)
  await page.evaluate(() => { window.offline = true })
  await button(page, 'Renvoyer le code').click()
  await expect(page.getByRole('alert')).toHaveText('Compte inaccessible.')
  await expect(page.getByText(/nouveau code/)).toHaveCount(0)
  await verify(page, '000042')
  await expect(page.getByRole('alert')).toHaveText('Compte inaccessible.')
  await expect(page.getByLabel('Code de confirmation')).toHaveValue('')
  await page.clock.fastForward(61_000)
  expect(await callsTo(page, 'creer_compte_cloud')).toBe(2)
  expect(await callsTo(page, 'renvoyer_code_cloud')).toBe(1)
  expect(await callsTo(page, 'confirmer_email_cloud')).toBe(1)
  await page.evaluate(() => { window.offline = false })
  await verify(page, '000042')
  await expect(page.getByText('Coffre local fermé')).toBeVisible()
})

test('une panne de messagerie ne confirme pas le compte et préserve la connexion par mot de passe', async ({ page }) => {
  // Le premier envoi est accepté, mais le destinataire ne reçoit rien.
  await register(page, { freeze: true })
  await page.clock.fastForward(60_000)
  await page.evaluate(() => { window.mailUnavailable = true })
  const resend = button(page, 'Renvoyer le code')
  await resend.click()
  await expect(page.getByRole('alert')).toContainText('Compte inaccessible')
  await expect(page.getByText(/nouveau code/)).toHaveCount(0)
  await page.clock.fastForward(60_000)
  expect(await callsTo(page, 'renvoyer_code_cloud')).toBe(1)
  await button(page, 'J’ai déjà un compte').click()
  await fill(page)
  await button(page, 'Se connecter').click()
  await expect(page.getByLabel('Code de confirmation')).toBeVisible()
  await expect(page.getByText('Compte Cloud connecté')).toHaveCount(0)

  await page.evaluate(() => { window.mailUnavailable = false })
  await resend.click()
  await verify(page, '123456')
  await button(page, 'Se déconnecter sur cet appareil').click()
  await page.evaluate(() => { window.mailUnavailable = true })
  await fill(page)
  await button(page, 'Se connecter').click()
  await expect(page.getByText('Compte Cloud connecté')).toBeVisible()
  expect(await callsTo(page, 'renvoyer_code_cloud')).toBe(2)
  expect(await callsTo(page, 'unlock')).toBe(0)
})

test('une session expirée pendant la consultation impose la reconnexion et laisse le coffre accessible hors ligne', async ({ page }) => {
  await page.clock.install()
  await start(page, { initial: 'connecte_persistant' })
  await button(page, 'Compte Cloud').click()
  await expect(page.getByText('Compte Cloud connecté')).toBeVisible()
  await page.evaluate(() => window.expireCloudSession())
  await page.clock.fastForward(31_000)
  await expect(page.getByText('Session expirée. Reconnectez-vous.')).toBeVisible()
  await expect(page.getByLabel('Mot de passe Cloud')).toHaveValue('')
  await expect(button(page, 'Se déconnecter sur cet appareil')).toHaveCount(0)
  expect(await callsTo(page, 'connecter_cloud')).toBe(0)
  expect(await callsTo(page, 'unlock')).toBe(0)
  await page.evaluate(() => { window.offline = true })
  await button(page, 'Retour au coffre local').click()
  await page.locator('#master-password').fill('maitre-local')
  await button(page, 'Déverrouiller').click()
  await expect(page.getByTestId('vault-workspace')).toBeVisible()
})

test('après déconnexion, le code consommé est refusé et le mot de passe reconnecte', async ({ page }) => {
  await register(page)
  const instructions = page.getByText(/Si votre adresse reste à confirmer/)
  await expect(instructions).toContainText('compte@example.invalid')
  const firstMessage = await instructions.innerText()
  await verify(page, '000042')
  await button(page, 'Se déconnecter sur cet appareil').click()
  // Réponse générique à une nouvelle inscription sur une adresse déjà confirmée.
  await button(page, 'Créer un compte Cloud').click()
  await fill(page)
  await button(page, 'Créer le compte').click()
  await expect(instructions).toHaveText(firstMessage)
  await expect(instructions).toContainText('J’ai déjà un compte')
  await expect(instructions).not.toContainText('message envoyé')
  await verify(page, '000042')
  await expect(page.getByRole('alert')).toContainText('déjà utilisé')
  await button(page, 'J’ai déjà un compte').click()
  await fill(page)
  await button(page, 'Se connecter').click()
  await expect(page.getByText('Coffre local fermé')).toBeVisible()
  expect(await callsTo(page, 'memoriser_session_cloud')).toBe(0)
  expect(await callsTo(page, 'unlock')).toBe(0)
})

test('la connexion et la déconnexion Cloud laissent le coffre fermé', async ({ page }) => {
  await start(page)
  await page.locator('#master-password').fill('maitre-local')
  await button(page, 'Compte Cloud').click()
  await expect(page.locator('#master-password')).toHaveCount(0)
  await expect(page.getByLabel('Mot de passe Cloud')).toHaveValue('')
  await fill(page)
  await button(page, 'Se connecter').click()
  await button(page, 'Revenir au coffre').click()
  await expect(page.locator('#master-password')).toHaveValue('')
  await button(page, 'Compte Cloud').click()
  await button(page, 'Se déconnecter sur cet appareil').click()
  await expect(page.getByLabel('Mot de passe Cloud')).toHaveValue('')
  const calls = await page.evaluate(() => window.calls)
  expect(calls.find(c => c.command === 'connecter_cloud').fields.sort()).toEqual(['email', 'motDePasseCloud'])
  expect(calls.some(c => c.leaked || ['charger', 'unlock', 'setup_master_password'].includes(c.command))).toBe(false)
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain('compte-fictif')
})

test('le verrouillage du coffre ne termine pas la session Cloud', async ({ page }) => {
  await start(page)
  await button(page, 'Compte Cloud').click()
  await fill(page)
  await button(page, 'Se connecter').click()
  await button(page, 'Revenir au coffre').click()
  await page.locator('#master-password').fill('maitre-local')
  await button(page, 'Déverrouiller').click()
  await expect(page.getByTestId('vault-workspace')).toBeVisible()
  await button(page, 'Verrouiller le coffre').first().click()
  await button(page, 'Compte Cloud').click()
  await expect(page.getByRole('heading', { name: 'Compte Cloud connecté' })).toBeVisible()
  expect(await page.evaluate(() => window.calls.some(c => c.command === 'deconnecter_cloud'))).toBe(false)
})

test('une panne Cloud ne bloque pas le déverrouillage local', async ({ page }) => {
  await start(page, { offline: true })
  await button(page, 'Compte Cloud').click()
  await fill(page)
  await button(page, 'Se connecter').click()
  await expect(page.getByRole('alert')).toHaveText('Compte inaccessible.')
  await expect(page.getByLabel('Mot de passe Cloud')).toHaveValue('')
  await button(page, 'Retour au coffre local').click()
  await page.locator('#master-password').fill('maitre-local')
  await button(page, 'Déverrouiller').click()
  await expect(page.getByTestId('vault-workspace')).toBeVisible()
  expect(await page.evaluate(() => window.calls.filter(c => c.leaked).map(c => c.command))).toEqual(['unlock'])
})

test('aucune saisie Cloud sans configuration publique', async ({ page }) => {
  await start(page, { enabled: false })
  await button(page, 'Compte Cloud').click()
  await expect(page.getByText(/n’est pas configuré/)).toBeVisible()
  await expect(page.locator('input')).toHaveCount(0)
  await button(page, 'Retour au coffre local').click()
  await expect(page.locator('#master-password')).toBeVisible()
})

for (const dark of [true, false]) {
  test(`la connexion est mémorisée sans action supplémentaire, thème ${dark ? 'sombre' : 'clair'}`, async ({ page }) => {
    await start(page, { dark })
    await button(page, 'Compte Cloud').click()
    await fill(page)
    await button(page, 'Se connecter').click()
    await expect(page.getByText(/renouvelée au démarrage/)).toBeVisible()
    await expect(button(page, 'Rester connecté sur cet appareil')).toHaveCount(0)
    expect(await callsTo(page, 'memoriser_session_cloud')).toBe(0)
    expect(await callsTo(page, 'connecter_cloud')).toBe(1)
    await button(page, 'Revenir au coffre').click()
    await expect(page.locator('#master-password')).toHaveValue('')
    await button(page, 'Compte Cloud').click()
    await button(page, 'Se déconnecter sur cet appareil').click()
    await expect(page.getByLabel('Mot de passe Cloud')).toHaveValue('')
  })
}

test('un échec du trousseau laisse une session temporaire', async ({ page }) => {
  await start(page, { available: false })
  await page.evaluate(() => { window.syncStatus = 'actif' })
  await button(page, 'Compte Cloud').click()
  await fill(page)
  await button(page, 'Se connecter').click()
  await expect(page.getByRole('heading', { name: 'Session temporaire' })).toBeVisible()
  await expect(button(page, 'Rester connecté sur cet appareil')).toHaveCount(0)
  await button(page, 'Revenir au coffre').click()
  await expect(page.locator('#master-password')).toHaveValue('')
})

for (const [initial, title] of [
  ['connecte_persistant', 'Compte Cloud connecté'],
  ['en_attente', 'Connexion en attente'],
  ['reprise_bloquee', 'Reprise impossible'],
  ['effacement_incomplet', 'Suppression à vérifier'],
]) {
  test(`la reprise ${initial} garde le coffre fermé et permet de se déconnecter`, async ({ page }) => {
    await start(page, { initial })
    await button(page, 'Compte Cloud').click()
    await expect(page.getByRole('heading', { name: title })).toBeVisible()
    await expect(page.getByText('Coffre local fermé')).toBeVisible()
    await button(page, 'Se déconnecter sur cet appareil').click()
    await expect(page.getByLabel('Mot de passe Cloud')).toHaveValue('')
    expect(await page.evaluate(() => window.calls.some(c => ['charger', 'unlock'].includes(c.command)))).toBe(false)
  })
}
