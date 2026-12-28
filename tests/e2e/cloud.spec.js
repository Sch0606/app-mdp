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
        case 'statut_cloud':
          if (args.synchronisation && window.checkBusy) {
            window.checkBusy = false
            throw 'Compte occupé. Réessayez dans un instant.'
          }
          return args.synchronisation && cloud.startsWith('connecte')
            ? window.syncStatus || 'facteur_requis' : cloud
        case 'gerer_ordinateurs_cloud': {
          window.operations.push(args.operation)
          if (window.accountReply) return window.accountReply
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
          if (window.delayLogout) await new Promise(resolve => { window.finishLogout = resolve })
          cloud = window.logoutStatus || 'deconnecte'
          return cloud
        case 'unlock': return { ouverture: 'test' }
        case 'setup_master_password': return { ouverture: 'test', recoveryKey: 'kit-fictif' }
        case 'charger': return window.categories || { Perso: [] }
        case 'charger_corbeille': return window.trash || []
        case 'charger_historique': return window.historyRows || []
        case 'lock': return { configured, unlocked: false }
        default: return undefined
      }
    }
    const listeners = new Map()
    window.emitCloud = (name, payload) => listeners.get(name)?.({ payload })
    window.listensToCloud = name => listeners.has(name)
    window.__TAURI__ = { core: { invoke: window.demoVault(invoke) }, updater: { check: async () => null },
      event: { listen: async (name, handler) => {
        listeners.set(name, handler)
        return () => { if (listeners.get(name) === handler) listeners.delete(name) }
      } } }
  }, { dark, configured, offline, enabled, initial, available, expectedPassword, weak })
  await page.goto('/')
  if (!configured) await page.getByRole('button', { name: 'Configurer plus tard' }).click()
  await expect(page.locator('#master-password')).toBeVisible()
  expect(await page.evaluate(() => window.calls.some(({ command }) => command.endsWith('_cloud')))).toBe(false)
}

const button = (page, name) => page.getByRole('button', { name, exact: true })
const pairing = page => page.getByRole('dialog', { name: 'Synchronisation', exact: true })

const approval = {
  etat: 'association', actif: false, admin: false, disponible: true,
  liaison: { phase: 'validation', demande: 'demande-fictive', appareils: [{ id: 'principal', name: 'Principal' }] },
}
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

test('la vue d’activité ouverte reflète les changements distants sans changer d’onglet', async ({ page }) => {
  await connectToVault(page, true, [complete])
  for (const [tab, rows, empty] of [['Historique', 'historyRows', 'Aucun historique'], ['Corbeille', 'trash', 'Corbeille vide']]) {
    await page.getByRole('tab', { name: tab }).click()
    await expect(page.getByText(empty)).toBeVisible()
    await page.evaluate(key => {
      window[key] = [{ categorie: 'Perso', entry: { plateforme: 'Version distante' }, timestamp: 1770000000 }]
      return window.emitCloud('vault-changed', 'cloud')
    }, rows)
    await expect(page.getByText('Version distante', { exact: true })).toBeVisible()
    await page.evaluate(key => {
      window[key] = []
      return window.emitCloud('vault-changed', 'cloud')
    }, rows)
    await expect(page.getByText(empty)).toBeVisible()
  }
  await expect(page.locator('#toast')).toBeEmpty()
})

for (const dark of [true, false]) {
  test('la connexion associe le second ordinateur sans fichier en thème ' + (dark ? 'sombre' : 'clair'), async ({ page }) => {
    await connectToVault(page, dark, [approval, complete])
    const popup = pairing(page)
    await expect(popup).toContainText('Le premier ordinateur peut rester éteint')
    const code = popup.getByLabel(/Code de l’application d’authentification/)
    await expect(code).toBeVisible()
    await expect(button(page, 'Perso, 1 accès')).toBeVisible()
    await expect(button(page, 'Synchronisation, Code requis')).toBeVisible()
    expect(await page.evaluate(() => window.operations)).toEqual(['connecter'])
    await code.fill('000 042')
    await code.press('Enter')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    expect(await page.evaluate(() => window.operations)).toEqual([
      'connecter', { valider_association: { demande: 'demande-fictive', facteur: 'principal', code: '000042' } },
    ])
    expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain('000042')
    await expect(button(page, 'Synchronisation, À jour')).toBeVisible()
    await expect(page.getByText(/comparaison|attente/i)).toHaveCount(0)
    await page.evaluate(() => {
      window.categories.Travail = [{ plateforme: 'Accès distant', email: 'distant@example.invalid', mdp: 'autre valeur fictive' }]
      window.emitCloud('vault-changed', 'cloud')
    })
    await expect(button(page, 'Travail, 1 accès')).toBeVisible()
    await expect(button(page, 'Perso, 1 accès')).toBeVisible()
    await expect(page.locator('#toast')).toBeEmpty()
    expect(await page.evaluate(() => window.calls.filter(c => c.leaked).map(c => c.command))).toEqual(['unlock'])
  })
}

for (const dark of [true, false]) {
  test('le premier ordinateur ne demande aucune préparation en thème ' + (dark ? 'sombre' : 'clair'), async ({ page }) => {
    const admin = { ...complete, admin: true }
    await connectToVault(page, dark, [admin])
    await page.evaluate(() => window.emitCloud('demande-association'))
    await expect(pairing(page)).toHaveCount(0)
    await page.locator('#settings-button').click()
    await button(page, 'Sauvegarde').click()
    await expect(page.locator('#settings-export-vault')).toBeVisible()
    await expect(page.getByRole('article', { name: 'Clave Cloud' })).toHaveCount(0)
    await button(page, 'Synchronisation').click()
    await expect(page.locator('#settings-export-vault')).toHaveCount(0)
    await expect(page.getByText(/Le premier ordinateur peut rester éteint/)).toBeVisible()
    await expect(button(page, 'Préparer un ajout')).toHaveCount(0)
    await expect(page.locator('#cloud-verification-code')).toHaveCount(0)
    expect(await page.evaluate(() => window.operations)).toEqual(['connecter'])
  })
}

test('un ancien coffre non migré propose de réessayer sans attente en boucle', async ({ page }) => {
  await page.clock.install()
  await connectToVault(page, true, [{ etat: 'indisponible', disponible: true }, approval])
  await expect(page.getByText(/se synchroniser une fois après la mise à jour/)).toBeVisible()
  await page.clock.runFor(10_000)
  expect(await page.evaluate(() => window.operations)).toEqual(['connecter'])
  await button(page, 'Réessayer').click()
  await expect(pairing(page).getByRole('textbox')).toBeVisible()
  expect(await page.evaluate(() => window.operations)).toEqual(['connecter', 'connecter'])
})

test('une panne pendant la publication de l’accès est reprise sans intervention sur le premier ordinateur', async ({ page }) => {
  await page.clock.install()
  const admin = { ...complete, admin: true }
  await connectToVault(page, true, [{ ...admin, etat: 'association_indisponible' }, admin])
  await expect(button(page, 'Synchronisation, À vérifier')).toBeVisible()
  await expect(pairing(page)).toHaveCount(0)
  await page.clock.runFor(4500)
  await expect(button(page, 'Synchronisation, À jour')).toBeVisible()
  expect(await page.evaluate(() => window.operations)).toEqual(['connecter', 'reprendre'])
})

test('un autre mot de passe maître se saisit localement après le code, sans rejouer le facteur', async ({ page }) => {
  const local = { ...approval, liaison: { phase: 'mot_de_passe' } }
  await connectToVault(page, true, [approval, local, { ...local, etat: 'mot_de_passe_incorrect' }, complete])
  await page.locator('#cloud-verification-code').fill('000042')
  await button(page, 'Autoriser').click()
  const master = pairing(page).getByLabel('Mot de passe maître du premier ordinateur')
  await master.fill('incorrect')
  await button(page, 'Synchroniser').click()
  await expect(master).toHaveValue('')
  await expect(page.getByRole('alert')).toContainText('Impossible d’ouvrir')
  await master.fill('autre secret de test')
  await button(page, 'Synchroniser').click()
  await expect(button(page, 'Synchronisation, À jour')).toBeVisible()
  expect(await page.evaluate(() => window.operations.filter(o => o.valider_association).length)).toBe(1)
  await page.evaluate(() => { window.syncStatus = 'actif' })
  await button(page, 'Verrouiller le coffre').first().click()
  await unlock(page)
  await expect(pairing(page)).toHaveCount(0)
  expect(await page.evaluate(() => window.operations.length)).toBe(4)
})

test('un code incorrect laisse la demande ouverte et permet de choisir l’application de secours', async ({ page }) => {
  const appareils = [...approval.liaison.appareils, { id: 'secours', name: 'Secours' }]
  await connectToVault(page, false, [{ ...approval, liaison: { ...approval.liaison, appareils } }, { etat: 'accepte', actif: true }])
  const code = page.locator('#cloud-verification-code')
  await page.getByLabel('Secours').check()
  await code.fill('0042')
  await button(page, 'Autoriser').click()
  await expect(page.getByRole('alert')).toContainText('6 chiffres')
  expect(await page.evaluate(() => window.operations)).toEqual(['connecter'])
  await code.fill('123456')
  await button(page, 'Autoriser').click()
  await expect(page.getByRole('alert')).toContainText('incorrect')
  await expect(code).toHaveValue('')
  await code.fill('000042')
  await button(page, 'Autoriser').click()
  await expect(page.locator('#cloud-pairing-title')).toHaveCount(0)
  expect(await page.evaluate(() => window.operations.at(-1).valider_association.facteur)).toBe('secours')
})

test('annuler ne valide aucune demande', async ({ page }) => {
  await connectToVault(page, true, [approval, { etat: 'annule', actif: true }])
  await button(page, 'Annuler').click()
  await expect(page.locator('#cloud-pairing-title')).toHaveCount(0)
  expect(await page.evaluate(() => window.operations)).toEqual(['connecter', { association: 'annuler' }])
})

test('une demande expirée disparaît sans envoyer le code ni bloquer le coffre', async ({ page }) => {
  await page.clock.install()
  await page.addInitScript(() => localStorage.setItem('clave-auto-lock-delay', '0'))
  await connectToVault(page, true, [approval])
  await page.locator('#cloud-verification-code').fill('000042')
  // Laisser tourner le contrôle de veille pour isoler l’expiration de la demande.
  await page.clock.runFor(300_001)
  await expect(page.locator('#cloud-pairing-title')).toHaveCount(0)
  await expect(button(page, 'Perso, 1 accès')).toBeVisible()
  expect(await page.evaluate(() => window.operations)).toEqual(['connecter'])
})

test('le verrouillage interrompt l’association et retire le code', async ({ page }) => {
  await connectToVault(page, false, [approval])
  await page.locator('#task-slot #cloud-verification-code').fill('000042')
  await button(page, 'Verrouiller le coffre').first().click()
  await expect(page.locator('#master-password')).toBeVisible()
  await expect(page.locator('#cloud-verification-code')).toHaveCount(0)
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

for (const dark of [true, false]) {
  test('la barre latérale suit le canal et ouvre les réglages sans notification en thème ' + (dark ? 'sombre' : 'clair'), async ({ page }) => {
    await start(page, { dark, initial: 'connecte_persistant' })
    await page.evaluate(() => { window.syncStatus = 'actif' })
    await unlock(page)
    const indicator = page.getByRole('button', { name: /^Synchronisation,/ })
    const emit = (event, payload) => page.evaluate(([name, data]) => window.emitCloud(name, data), [event, payload])
    await expect(indicator).toHaveText(/Connexion…/)
    await emit('realtime-cloud', 'abonne')
    await emit('rapport-cloud', { ...complete, derniere: 1800000000 })
    await expect(indicator).toHaveAccessibleName(/^Synchronisation, À jour · \d\d:\d\d$/)
    await emit('realtime-cloud', 'distant')
    await emit('auto-cloud', true)
    await expect(indicator).toContainText('En cours…')
    await expect(indicator.locator('.spin')).toHaveCSS('animation-name', 'none')
    await emit('auto-cloud', false)
    await emit('rapport-cloud', { ...complete, etat: 'hors_ligne' })
    await expect(indicator).toContainText('Hors ligne')
    await emit('rapport-cloud', complete)
    await emit('realtime-cloud', 'reconnexion')
    await expect(indicator).toContainText('Reconnexion…')
    await emit('realtime-cloud', 'abonne')
    await expect(indicator).toContainText('À jour')
    await emit('rapport-cloud', { ...complete, etat: 'acces' })
    await expect(indicator).toContainText('Accès refusé')
    await expect(page.locator('#toast')).toBeEmpty()
    await page.setViewportSize({ width: 900, height: 680 })
    await expect(indicator.locator('svg').first()).toBeVisible()
    await expect(indicator).toHaveAccessibleName('Synchronisation, Accès refusé')
    await indicator.click()
    await expect(page.getByRole('heading', { name: 'Ordinateurs et synchronisation' })).toBeVisible()
    await expect(page.getByText(/Accès refusé\./)).toBeVisible()
    expect(await page.evaluate(() => window.operations)).toEqual([])
    await button(page, 'Verrouiller').click()
    await expect(page.locator('#master-password')).toBeVisible()
    await emit('rapport-cloud', complete)
    await expect(indicator).toHaveCount(0)
  })
}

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

test('si le premier rapport a été manqué, la reprise ne lance aucune association', async ({ page }) => {
  await page.clock.install()
  await start(page, { initial: 'connecte_persistant' })
  await page.evaluate(reply => {
    window.syncStatus = 'actif'
    window.outcomes = [reply]
  }, { ...complete, admin: true })
  await unlock(page)
  await expect(button(page, 'Synchronisation, Connexion…')).toBeVisible()
  await page.clock.runFor(15_100)
  await expect(button(page, 'Synchronisation, À jour')).toBeVisible()
  expect(await page.evaluate(() => window.listensToCloud('demande-association'))).toBe(false)
  await page.clock.runFor(16_000)
  expect(await page.evaluate(() => window.operations)).toEqual(['reprendre'])
})

test('la première synchronisation reprend au retour du réseau sans nouvelle action', async ({ page }) => {
  await connectToVault(page, true, [{ etat: 'hors_ligne', actif: false, disponible: true }, complete])
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect.poll(() => page.evaluate(() => window.operations)).toEqual(['connecter', 'connecter'])
  await expect(page.locator('#cloud-pairing-title')).toHaveCount(0)
})

test('un compte occupé au déverrouillage ne bloque pas la première association du Mac', async ({ page }) => {
  await start(page, { initial: 'connecte_temporaire' })
  await page.evaluate(reply => {
    window.checkBusy = true
    window.syncStatus = 'pret'
    window.outcomes = [{ etat: 'trousseau_mac', disponible: true }, reply]
  }, complete)
  await unlock(page)
  await button(page, 'Utiliser le trousseau de session').click()
  await expect(button(page, 'Synchronisation, À jour')).toBeVisible()
  expect(await page.evaluate(() => window.operations)).toEqual(['connecter', 'connecter_avec_trousseau'])
})

test('Actualiser distingue une reprise en attente et relance l’association dès que le compte est prêt', async ({ page }) => {
  await start(page, { initial: 'connecte_temporaire', dark: false })
  await page.evaluate(() => {
    window.syncStatus = 'pret'
    window.accountReply = 'en_attente'
  })
  await unlock(page)
  await page.locator('#settings-button').click()
  await button(page, 'Synchronisation').click()
  const cloud = page.getByRole('article', { name: 'Clave Cloud' })
  await expect(cloud).toContainText('Renouvellement de la session')
  await expect(page.getByText(/Connectez-vous à Clave Cloud/)).toHaveCount(0)
  await page.evaluate(reply => {
    window.accountReply = null
    window.outcomes = [reply]
  }, complete)
  await button(page, 'Actualiser les ordinateurs').click()
  await expect(button(page, 'Synchroniser maintenant')).toBeEnabled()
  expect(await page.evaluate(() => window.operations)).toEqual(['connecter', 'connecter'])
})

test('le coffre indique le facteur manquant sans inviter à reconnecter un compte déjà ouvert', async ({ page }) => {
  await start(page, { initial: 'connecte_persistant' })
  await unlock(page)
  await button(page, 'Synchronisation, À configurer').click()
  await expect(page.getByRole('article', { name: 'Clave Cloud' })).toContainText('Sécurité du compte')
  await button(page, 'Actualiser les ordinateurs').click()
  expect(await page.evaluate(() => window.operations)).toEqual([])
})

test('un nettoyage bloqué ne se transforme pas en demande de connexion après actualisation', async ({ page }) => {
  await start(page, { initial: 'effacement_incomplet' })
  await unlock(page)
  await page.locator('#settings-button').click()
  await button(page, 'Synchronisation').click()
  await button(page, 'Actualiser les ordinateurs').click()
  await expect(page.getByRole('article', { name: 'Clave Cloud' })).toContainText('La déconnexion n’a pas pu être confirmée')
  await expect(page.getByText(/Connectez-vous à Clave Cloud/)).toHaveCount(0)
  expect(await page.evaluate(() => window.operations)).toEqual([])
})

test('le verrouillage annule la reprise de session planifiée', async ({ page }) => {
  await page.clock.install()
  await start(page, { initial: 'en_attente' })
  await unlock(page)
  await expect(button(page, 'Synchronisation, En attente')).toBeVisible()
  await button(page, 'Verrouiller le coffre').first().click()
  await expect(page.locator('#master-password')).toBeVisible()
  await page.clock.runFor(16_000)
  expect(await callsTo(page, 'statut_cloud')).toBe(1)
  expect(await page.evaluate(() => window.operations)).toEqual([])
})

for (const dark of [true, false]) {
  test('le Mac peut choisir le trousseau de session ' + (dark ? 'au déverrouillage' : 'depuis Synchronisation'), async ({ page }) => {
    const choice = 'Utiliser le trousseau de session'
    await connectToVault(page, dark, [
      { etat: 'trousseau_mac', actif: false, disponible: true },
      approval, complete,
    ])
    await expect(button(page, choice)).toBeEnabled()
    await expect(page.getByText(/La demande expire après cinq minutes/)).toHaveCount(0)
    if (!dark) {
      await button(page, 'Plus tard').click()
      await page.locator('#settings-button').click()
      await button(page, 'Synchronisation').click()
      await expect(page.getByText(/Synchronisation désactivée/)).toHaveCount(0)
      await expect(button(page, 'Synchroniser ce coffre')).toHaveCount(0)
    }
    expect(await page.evaluate(() => window.operations)).toEqual(['connecter'])
    await button(page, choice).click()
    await expect(pairing(page)).toBeVisible()
    await page.locator('#cloud-verification-code').fill('000042')
    await button(page, 'Autoriser').click()
    await expect.poll(() => page.evaluate(() => window.operations)).toEqual([
      'connecter', 'connecter_avec_trousseau', { valider_association: { demande: 'demande-fictive', facteur: 'principal', code: '000042' } },
    ])
    await expect(pairing(page)).toHaveCount(0)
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
  await expect(button(page, 'Synchronisation, En pause')).toBeVisible()
  await page.locator('#settings-button').click()
  await button(page, 'Synchronisation').click()
  await expect(button(page, 'Reprendre la synchronisation')).toBeEnabled()
  expect(await page.evaluate(() => window.operations)).toEqual([])
  await page.evaluate(reply => { window.outcomes = [reply] }, complete)
  await button(page, 'Reprendre la synchronisation').click()
  await expect(button(page, 'Synchroniser maintenant')).toBeEnabled()
  await expect(page.getByText('Synchronisation terminée.')).toHaveCount(0)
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
  await page.evaluate(reply => {
    window.syncStatus = 'pret'
    window.outcomes = [reply]
  }, approval)
  await button(page, 'Compte Cloud').click()
  await fill(page)
  await button(page, 'Se connecter').click()
  await expect(page.getByText('Protéger cet ordinateur')).toBeVisible()
  await page.locator('#master-password').fill('Nouveau-Secret-1')
  await button(page, 'Créer le coffre').click()
  await expect(page.locator('#recovery-key-value')).toBeVisible()
  await expect(pairing(page)).toHaveCount(0)
  expect(await page.evaluate(() => window.operations)).toEqual([])
  await page.locator('#recovery-kit-saved').check()
  await page.locator('#confirm-recovery-kit').click()
  await expect.poll(() => page.evaluate(() => window.operations)).toEqual(['connecter'])
  await expect(pairing(page).getByLabel(/Code de l’application d’authentification/)).toBeVisible()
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

test('la déconnexion signale son avancement et laisse se reconnecter si le nettoyage est différé', async ({ page }) => {
  await start(page, { initial: 'effacement_incomplet' })
  await page.evaluate(() => {
    window.delayLogout = true
    window.logoutStatus = 'deconnecte_nettoyage_en_attente'
  })
  await button(page, 'Compte Cloud').click()
  await button(page, 'Se déconnecter sur cet appareil').click()
  await expect(button(page, 'Déconnexion…')).toBeDisabled()
  await page.evaluate(() => window.finishLogout())
  await expect(page.getByRole('heading', { name: 'Se connecter' })).toBeVisible()
  await expect(page.getByRole('alert')).toContainText('Déconnexion effectuée sur cet appareil')
  await page.evaluate(() => { window.delayLogout = false })
  await button(page, 'Réessayer le nettoyage').click()
  await expect(page.getByText(/Nettoyage toujours impossible/)).toBeVisible()
  await page.evaluate(() => { window.logoutStatus = 'deconnecte' })
  await button(page, 'Réessayer le nettoyage').click()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await expect(page.getByLabel('Mot de passe Cloud')).toHaveValue('')
  expect(await callsTo(page, 'deconnecter_cloud')).toBe(3)
})

test('un refus de désactiver la reprise affiche une erreur et permet de réessayer la déconnexion', async ({ page }) => {
  await start(page, { initial: 'effacement_incomplet', dark: false })
  await page.evaluate(() => { window.logoutStatus = 'effacement_incomplet' })
  await button(page, 'Compte Cloud').click()
  const logout = button(page, 'Se déconnecter sur cet appareil')
  await logout.click()
  await expect(page.getByRole('alert')).toContainText('La reprise automatique reste possible')
  await expect(page.getByLabel('Mot de passe Cloud')).toHaveCount(0)
  await page.evaluate(() => { window.logoutStatus = 'deconnecte_localement' })
  await logout.click()
  await expect(page.getByRole('alert')).toContainText('La révocation sur le serveur')
  await expect(page.getByLabel('Mot de passe Cloud')).toHaveValue('')
})

test('une session temporaire avec nettoyage en attente peut associer le Mac puis se déconnecter', async ({ page }) => {
  await start(page, { initial: 'connecte_nettoyage_en_attente' })
  await page.evaluate(reply => {
    window.syncStatus = 'pret'
    window.outcomes = [{ etat: 'trousseau_mac', disponible: true }, reply]
  }, complete)
  await button(page, 'Compte Cloud').click()
  await expect(page.getByText(/Compte Cloud connecté/)).toBeVisible()
  await button(page, 'Revenir au coffre').click()
  await unlock(page)
  await button(page, 'Utiliser le trousseau de session').click()
  await expect(button(page, 'Synchronisation, À jour')).toBeVisible()
  await button(page, 'Verrouiller le coffre').first().click()
  await button(page, 'Compte Cloud').click()
  await button(page, 'Se déconnecter sur cet appareil').click()
  await expect(page.getByText('Compte déconnecté sur cet appareil.')).toBeVisible()
  await button(page, 'Retour au coffre local').click()
  await unlock(page)
  await expect(page.getByRole('button', { name: /^Synchronisation,/ })).toHaveCount(0)
  expect(await page.evaluate(() => window.operations)).toEqual(['connecter', 'connecter_avec_trousseau'])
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
