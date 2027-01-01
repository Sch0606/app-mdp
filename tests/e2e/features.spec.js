import { demoVault } from '../../src/dev/demoVault.js'
import { test, expect } from '@playwright/test'

async function installTauri(page, options = {}) {
  await page.addInitScript({ content: `window.demoVault = ${demoVault.toString()}` })
  await page.addInitScript((options) => {
    // Ces scénarios décrivent le thème clair ; le thème sombre est le défaut de l’app.
    if (localStorage.getItem('clave-dark-mode') === null) localStorage.setItem('clave-dark-mode', 'false')
    const vault = {
      Perso: [
        { plateforme: 'Banque', email: 'moi@example.fr', mdp: 'password', site: 'https://banque.fr', notes: '', totp_secret: '', tags: ['finances'], favorite: false, updated_at: 2_000_000 },
        { plateforme: 'GitLab', email: 'dev@example.fr', mdp: 'Tres-Long-Unique-2026!', site: 'https://gitlab.com', notes: '', totp_secret: '', tags: ['travail'], favorite: false, updated_at: 2_000_000 },
      ],
    }
    if (options.duplicates) {
      vault.Travail = [{ plateforme: 'GitLab', email: 'Dev@example.fr', mdp: 'ancien', site: 'www.gitlab.com', notes: 'Import Edge', totp_secret: 'JBSWY3DPEHPK3PXP', tags: [], favorite: false, created_at: 1, updated_at: 1_000_000 }]
    }
    if (options.manyPairs) {
      vault.Perso = Array.from({ length: 6 }, (_, index) => ({
        ...vault.Perso[0], plateforme: `Compte ${index + 1}`, email: `compte${index + 1}@example.fr`,
      }))
      vault.Travail = vault.Perso.map(entry => ({ ...entry, mdp: 'Autre-exemple-42', updated_at: 1_000_000 }))
    }
    if (options.clean) vault.Perso = [{ ...vault.Perso[1], updated_at: Math.floor(Date.now() / 1000) }]
    if (options.empty) vault.Perso = []
    let auth = { configured: options.configured ?? true, unlocked: options.unlocked ?? true, recovery_configured: options.recovery ?? true }
    let systemLock = { supported: true, onSessionLock: true, onSleep: true }
    const listeners = new Map()
    window.__calls = []
    window.__emit = (name, payload) => (listeners.get(name) || []).forEach((handler) => handler({ event: name, payload }))
    if (options.decalage) {
      vault.Perso.push({ ...vault.Perso[1], plateforme: 'Voisin' })
      for (const row of vault.Perso) row.identity = crypto.randomUUID()
      window.__retirerPremier = () => {
        vault.Perso.shift()
        window.__emit('vault-changed', null)
      }
    }
    if (options.editionConcurrente) {
      vault.Perso[1].identity = 'fiche-stable'
      vault.Perso[1].site = 'https://gitlab.com/'
      window.__actualiserSecret = () => {
        vault.Perso[1].mdp = 'variante-fictive'
        vault.Perso[1].updated_at++
        window.__emit('vault-changed', null)
      }
    }

    const invoke = async (command, args = {}) => {
      window.__calls.push({ command, args })
      switch (command) {
        case 'gerer_ordinateurs_cloud': return { coffre: {
          etat: args.operation === 'actualiser' ? 'autorise' : 'termine',
          admin: true, actif: options.essai, essai: options.essai,
          demandes: [['candidat', 'Deuxième ordinateur · windows']], derniere: 1800000000,
        } }
        case 'signaler_activite': return undefined
        case 'auth_status': return structuredClone(auth)
        case 'biometrie_status': return { isAvailable: !!options.biometry || !!options.biometryReady, isEnabled: !!options.biometry, biometryType: 'None', error: null }
        case 'charger': return structuredClone(vault)
        case 'modifier': {
          const row = vault[args.categorie][args.index]
          if (options.editionConcurrente && args.referenceOrigine) {
            row.notes = args.notes ?? row.notes
            row.email = args.email
          }
          if (options.decalage && args.reference !== JSON.stringify([args.categorie, args.index, row.identity])) {
            throw new Error('Cet accès a changé. Sélectionnez-le de nouveau.')
          }
          return undefined
        }
        case 'unlock': auth = { ...auth, unlocked: true }; return structuredClone(auth)
        case 'lock': auth = { ...auth, unlocked: false }; return structuredClone(auth)
        case 'setup_master_password':
          auth = { configured: true, unlocked: true, recovery_configured: true }
          return { ...auth, recoveryKey: 'ABCD-EFGH-IJKL-MNOP-QRST-UVWX-YZ23-4567' }
        case 'recuperer_coffre':
          if (args.cleRecuperation.replace(/[^a-z0-9]/gi, '').toUpperCase() !== 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567') throw new Error('Cle de recuperation incorrecte.')
          auth = { ...auth, unlocked: true }
          return structuredClone(auth)
        case 'creer_cle_recuperation': return 'A1234567890123456789'
        case 'annuler_cle_recuperation': return
        case 'confirmer_cle_recuperation':
          if (options.wrongPdf) {
            options.wrongPdf = false
            throw new Error('Le PDF ne correspond pas au fichier provisoire enregistré.')
          }
          auth = { ...auth, recovery_configured: true, kit_id: 'A1234567890123456789', unlocked: false }
          if (options.lostAck) {
            auth.storage_warning = 'Génération différente. Conservez vos deux kits.'
            throw new Error('Réponse interrompue')
          }
          return true
        case 'changer_mot_de_passe_maitre':
        case 'desactiver_biometrie':
          auth = { ...auth, unlocked: false }
          options.biometry = false
          return !options.cleanupFailure
        case 'domaines_2fa': return options.directory ?? ['github.com']
        case 'verifier_fuites':
          if (options.partial && args.mode === 'cache') {
            const checkedAt = Math.floor(Date.now() / 1000)
            return { compromised: [], checked: 1, missing: 1, checkedAt, expiresAt: checkedAt + 86400 }
          }
          if (options.failRefresh && args.mode === 'refresh') throw new Error('Connexion interrompue.')
          return undefined
        case 'verifier_extension':
          if (args.password !== 'maître-fictif') throw 'Mot de passe incorrect ou fichier altéré.'
          return undefined
        case 'verrouillage_systeme_status': return structuredClone(systemLock)
        case 'definir_verrouillage_systeme':
          systemLock = { ...systemLock, onSessionLock: args.onSessionLock, onSleep: args.onSleep }
          return structuredClone(systemLock)
        case 'ajouter':
          vault[args.categorie].push({ plateforme: args.plateforme, email: args.email, mdp: args.mdp, site: args.site, notes: args.notes, totp_secret: args.totpSecret, tags: args.tags, updated_at: 2_000_000 })
          return undefined
        case 'previsualiser_import':
          return [
            { categorie: 'Banques', plateforme: 'Crédit', email: 'moi', mdp: 'x', site: '', notes: '', totp_secret: '', tags: [] },
            { categorie: 'Import KeePass', plateforme: 'Wifi', email: 'admin', mdp: 'y', site: '', notes: '', totp_secret: '', tags: [] },
          ]
        case 'importer_selection':
          args.entries.forEach((entry) => { (vault[entry.categorie] ||= []).push(entry) })
          return structuredClone(vault)
        case 'fusionner_doublons':
          vault[args.categorieRetiree].splice(args.indexRetire, 1)
          return structuredClone(vault)
        case 'charger_historique':
        case 'charger_corbeille': return []
        case 'partager_acces': return { url: `${args.serveur}/s/CvkvOy5tROwLcTlbT9cabw#fQgeS3WxN9LJW1qEPNf-N-DHzfOq8D9gcl5zLYiwp-0`, expiresAt: 2_000_000_000_000 }
        default: return undefined
      }
    }

    const bridge = window.demoVault(invoke)
    window.__TAURI__ = {
      core: { invoke: async (command, args) => {
        const result = await bridge(command, args)
        if (options.editionConcurrente && command === 'charger') {
          const row = result.categories.Perso[1]
          row.reference = String(row.updated_at)
        }
        return result
      } },
      clipboardManager: { writeText: async (value) => { window.__copied = value }, readText: async () => window.__copied || '', clear: async () => { window.__copied = '' } },
      updater: { check: async () => null },
      process: { relaunch: async () => {} },
      app: { getVersion: async () => '0.3.1' },
      event: {
        listen: async (name, handler) => {
          listeners.set(name, [...(listeners.get(name) || []), handler])
          return () => listeners.set(name, (listeners.get(name) || []).filter((item) => item !== handler))
        },
      },
    }
  }, options)
  await page.goto('/')
  await expect(page.locator('#launch-screen')).toHaveCount(0, { timeout: 15000 })
}

test('un rechargement décale la fiche sans remplacer le brouillon ni modifier la voisine', async ({ page }) => {
  await installTauri(page, { decalage: true })
  await page.getByRole('button', { name: 'Afficher GitLab' }).press('Enter')
  await page.locator('#detail-edit').click()
  await page.locator('#plateforme').fill('Brouillon')
  await page.evaluate(() => window.__retirerPremier())
  await expect(page.locator('.entry-row')).toHaveCount(2)
  await page.locator('.btn-ajouter').click()
  await expect(page.getByText('Cet accès a changé. Sélectionnez-le de nouveau.')).toBeVisible()
  await expect(page.locator('#plateforme')).toHaveValue('Brouillon')
  await page.locator('#close-entry-drawer').click()
  await expect(page.locator('.detail-title')).toContainText('GitLab')
  await expect(page.getByRole('button', { name: 'Afficher Voisin' })).toBeVisible()
})

test('transmet les deux références après actualisation du secret sans renvoyer le secret', async ({ page }) => {
  await installTauri(page, { editionConcurrente: true })
  await page.getByRole('button', { name: 'Afficher GitLab' }).press('Enter')
  await page.locator('#detail-edit').click()
  await page.locator('#email').fill('autre@example.fr')
  await page.evaluate(() => window.__actualiserSecret())
  await expect(page.getByText('Accès enregistré depuis le navigateur.')).toBeVisible()
  await expect(page.locator('#email')).toHaveValue('autre@example.fr')
  await page.locator('.btn-ajouter').click()
  await expect(page.getByText('Accès modifié.')).toBeVisible()
  const args = await page.evaluate(() => window.__calls.find(item => item.command === 'modifier').args)
  expect(args).toMatchObject({
    referenceOrigine: '2000000', reference: '2000001', email: 'autre@example.fr',
    site: 'https://gitlab.com/', mdp: null, notes: null, totpSecret: null,
  })
})

for (const dark of [true, false]) {
  test(`enregistre sans choix manuel ni exposition des variantes en thème ${dark ? 'sombre' : 'clair'}`, async ({ page }) => {
    await page.addInitScript(value => localStorage.setItem('clave-dark-mode', String(value)), dark)
    await installTauri(page, { editionConcurrente: true })
    await page.getByRole('button', { name: 'Afficher GitLab' }).press('Enter')
    await page.locator('#detail-edit').click()
    await page.locator('#mdp').fill('secret-fictif-du-brouillon')
    await page.locator('#entry-notes').fill('note-fictive')
    await page.evaluate(() => window.__actualiserSecret())
    await expect(page.getByText('Accès enregistré depuis le navigateur.')).toBeVisible()
    await page.locator('.btn-ajouter').click()
    await expect(page.getByText('Accès modifié.')).toBeVisible()
    await expect(page.getByRole('region', { name: 'Modifications simultanées' })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Valider les choix' })).toHaveCount(0)
    await expect(page.locator('body')).not.toContainText(/variante-fictive|secret-fictif-du-brouillon|note-fictive/)
    const calls = await page.evaluate(() => window.__calls.filter(c => c.command === 'modifier'))
    expect(calls).toHaveLength(1)
    expect(calls[0].args).toMatchObject({ referenceOrigine: '2000000', reference: '2000001', notes: 'note-fictive' })
    expect(calls[0].args).not.toHaveProperty('choix')
  })
}

test('ajoute des étiquettes, les affiche et filtre par étiquette', async ({ page }) => {
  await installTauri(page)
  await page.locator('#new-access').click()
  await page.locator('#plateforme').fill('Impôts')
  await page.locator('#mdp').fill('Secret-123!')
  await page.locator('#entry-tags').fill('#Finances, Admin')
  await page.locator('#entry-tags').press('Enter')
  await expect(page.locator('.tag-chip')).toHaveText(['#finances', '#admin'])
  await page.locator('.entry-panel .btn-ajouter').click()

  const call = await page.evaluate(() => window.__calls.find((item) => item.command === 'ajouter'))
  expect(call.args.tags).toEqual(['finances', 'admin'])
  await expect(page.locator('.entry-row').filter({ hasText: 'Impôts' }).locator('.entry-tag')).toHaveText(['#finances', '#admin'])

  await page.locator('.tag-filter[data-tag="finances"]').click()
  await expect(page.locator('.entry-row')).toHaveCount(2)
  await page.locator('.tag-filter[data-tag="finances"]').click()
  await expect(page.locator('.entry-row')).toHaveCount(3)

  await page.locator('#search-input').fill('#trav')
  await expect(page.locator('.entry-summary strong')).toHaveText(['GitLab'])
})

test('Santé permet de parcourir chaque liste et de corriger un accès après le cinquième', async ({ page }) => {
  await installTauri(page, { manyPairs: true })
  await page.getByRole('tab', { name: 'Santé' }).click()
  const duplicates = page.locator('#duplicate-card')
  const weak = page.locator('.health-card').filter({ hasText: 'Mots de passe faibles' })
  await expect(duplicates.locator('header strong')).toHaveText('6')
  await expect(duplicates.getByRole('button', { name: 'Comparer' })).toHaveCount(5)
  await expect(weak.getByRole('button', { name: /Corriger/ })).toHaveCount(5)
  await duplicates.getByRole('button', { name: /1 autre paire/ }).press('Enter')
  await expect(duplicates.getByRole('button', { name: 'Comparer' })).toBeFocused()
  await duplicates.getByRole('button', { name: 'Comparer' }).click()
  await expect(duplicates.getByRole('table')).toContainText('compte6@example.fr')
  await duplicates.getByRole('button', { name: /Précédentes/ }).click()
  await expect(duplicates).toContainText('Compte 1')
  await duplicates.getByRole('button', { name: /1 autre paire/ }).click()
  await duplicates.getByRole('button', { name: 'Ce ne sont pas des doublons' }).click()
  await expect(duplicates.locator('header strong')).toHaveText('5')
  await expect(duplicates.getByRole('button', { name: 'Comparer' })).toHaveCount(5)
  await expect(duplicates.getByRole('button', { name: /Précédentes/ })).toHaveCount(0)
  await expect(weak.locator('header strong')).toHaveText('6')
  await weak.getByRole('button', { name: /1 autre entrée/ }).press('Enter')
  await expect(weak.getByRole('button', { name: /Changer sur le site.*Compte 6/ })).toBeVisible()
  await expect(weak.getByRole('button', { name: /Compte 6.*Corriger/ })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.locator('#plateforme')).toHaveValue('Compte 6')
})

test('Santé ignore les contrôles sans objet pour un coffre vide', async ({ page }) => {
  await installTauri(page, { empty: true })
  await page.getByRole('tab', { name: 'Santé' }).click()
  await expect(page.getByText('Aucun mot de passe à vérifier.')).toBeVisible()
  await expect(page.getByRole('region', { name: 'Santé du coffre' })).toContainText('Aucune action urgente')
  expect(await page.evaluate(() => window.__calls.filter(({ command }) => ['verifier_fuites', 'domaines_2fa'].includes(command)))).toEqual([])
})

test('Santé distingue une vérification manquante d’un bilan sans alerte', async ({ page }) => {
  await installTauri(page, { clean: true })
  await page.getByRole('tab', { name: 'Santé' }).click()
  const summary = page.getByRole('region', { name: 'Santé du coffre' })
  await expect(summary).toContainText('Fuites non vérifiées')
  await page.getByRole('button', { name: 'Vérifier les fuites' }).click()
  await expect(summary).toContainText('Aucune action urgente')
})

test('Santé ne présente pas un annuaire 2FA vide comme un résultat négatif', async ({ page }) => {
  await installTauri(page, { clean: true, directory: [] })
  await page.getByRole('tab', { name: 'Santé' }).click()
  const card = page.locator('.health-card').filter({ hasText: 'Double vérification non activée' })
  await expect(card).toContainText('Aucune recommandation sans l’annuaire 2FA.')
  await expect(card.locator('header strong')).toHaveText('–')
  await page.getByRole('button', { name: 'Vérifier les fuites' }).click()
  await expect(page.getByRole('region', { name: 'Santé du coffre' })).toContainText('Bilan partiel')
})

test('réutilise les résultats de fuite en revenant dans Santé, sans requête réseau automatique', async ({ page }) => {
  await installTauri(page)
  await page.getByRole('tab', { name: 'Santé' }).click()
  const card = page.locator('.health-card').filter({ hasText: 'Mots de passe divulgués' })
  const modes = () => page.evaluate(() => window.__calls.filter(item => item.command === 'verifier_fuites').map(item => item.args.mode))
  await expect(card).toContainText('cinq premiers caractères')
  await expect(card.locator('#check-breaches')).toBeEnabled()
  expect(await modes()).toEqual(['cache'])
  await card.locator('#check-breaches').click()
  await expect(card.locator('header strong')).toHaveText('1')
  await expect(card).toContainText('Banque')
  await expect(card).toContainText('9 659 365 fois')
  await page.getByRole('tab', { name: 'Accès' }).click()
  await expect(card).toHaveCount(0)
  await page.getByRole('tab', { name: 'Santé' }).click()
  await expect(card).toContainText('Banque')
  await expect(card).toContainText('24 h')
  expect(await modes()).toEqual(['cache', 'check', 'cache'])
  await card.getByRole('button', { name: 'Tout revérifier' }).click()
  await expect.poll(modes).toEqual(['cache', 'check', 'cache', 'refresh'])
})

test('un cache partiel ne donne pas de faux feu vert et propose de vérifier les mots de passe restants', async ({ page }) => {
  await installTauri(page, { partial: true })
  await page.getByRole('tab', { name: 'Santé' }).click()
  const card = page.locator('.health-card').filter({ hasText: 'Mots de passe divulgués' })
  await expect(card).toContainText('Il reste 1 mot de passe à vérifier.')
  await expect(card).not.toContainText('Aucune fuite connue')
  await card.getByRole('button', { name: 'Terminer la vérification' }).click()
  await expect(card).toContainText('Banque')
  const modes = await page.evaluate(() => window.__calls.filter(item => item.command === 'verifier_fuites').map(item => item.args.mode))
  expect(modes).toEqual(['cache', 'check'])
})

test('une actualisation en échec conserve les alertes encore valables', async ({ page }) => {
  await installTauri(page, { failRefresh: true })
  await page.getByRole('tab', { name: 'Santé' }).click()
  const card = page.locator('.health-card').filter({ hasText: 'Mots de passe divulgués' })
  await card.locator('#check-breaches').click()
  await card.getByRole('button', { name: 'Tout revérifier' }).click()
  await expect(card.getByRole('alert')).toHaveText('Connexion interrompue.')
  await expect(card).toContainText('Banque')
  await expect(card).not.toContainText('Aucune fuite connue')
})

test('compare, écarte puis fusionne les doublons dans la santé du coffre', async ({ page }) => {
  await installTauri(page, { duplicates: true })
  await page.getByRole('tab', { name: 'Santé' }).click()
  const card = page.locator('#duplicate-card')
  await expect(card.locator('header strong')).toHaveText('1')
  await expect(card).toContainText('Perso / Travail')

  await card.getByRole('button', { name: 'Comparer' }).click()
  await expect(card.locator('.duplicate-compare tr.differs th')).toContainText(['Site', 'Catégorie', 'Mot de passe', '2FA', 'Notes'])
  await expect(card.locator('.duplicate-compare')).not.toContainText('Tres-Long')

  await card.getByRole('button', { name: 'Fusionner' }).click()
  const call = await page.evaluate(() => window.__calls.find((item) => item.command === 'fusionner_doublons'))
  expect(call.args).toEqual({
    categorieGardee: 'Perso', indexGarde: 1, referenceGardee: JSON.stringify(['Perso', 1]),
    categorieRetiree: 'Travail', indexRetire: 0, referenceRetiree: JSON.stringify(['Travail', 0]),
  })
  await expect(card.locator('header strong')).toHaveText('0')
})

test('mémorise les paires marquées comme différentes', async ({ page }) => {
  await installTauri(page, { duplicates: true })
  await page.getByRole('tab', { name: 'Santé' }).click()
  const card = page.locator('#duplicate-card')
  await card.getByRole('button', { name: 'Pas des doublons' }).click()
  await expect(card.locator('header strong')).toHaveText('0')
  const stored = await page.evaluate(() => localStorage.getItem('clave-dismissed-duplicates'))
  expect(stored).toMatch(/^\["[0-9a-f]{64}"\]$/)
  await page.reload()
  await page.getByRole('tab', { name: 'Santé' }).click()
  await expect(page.locator('#duplicate-card header strong')).toHaveText('0')
})

test('affiche le kit de secours à la création du coffre', async ({ page }) => {
  await installTauri(page, { configured: false, unlocked: false, recovery: false })
  await page.getByRole('button', { name: 'Configurer plus tard' }).click()
  await page.locator('#master-password').fill('Nouveau-Secret-1')
  await page.getByRole('button', { name: 'Créer le coffre' }).click()

  await expect(page.locator('#recovery-key-value')).toContainText('ABCD-EFGH-IJKL-MNOP')
  await expect(page.locator('#confirm-recovery-kit')).toBeDisabled()
  const download = page.waitForEvent('download')
  await page.locator('#download-recovery-kit').click()
  expect((await download).suggestedFilename()).toMatch(/^clave-kit-de-secours-.*\.pdf$/)
  await page.locator('#recovery-kit-saved').check()
  await page.locator('#confirm-recovery-kit').click()
  await expect(page.locator('#recovery-key-value')).toHaveCount(0)
  await expect(page.getByTestId('vault-workspace')).toBeVisible()
})

test('récupère le coffre avec la clé de récupération', async ({ page }) => {
  await installTauri(page, { unlocked: false })
  await page.locator('#forgot-password').click()
  await page.locator('#recovery-key').fill('abcd efgh ijkl mnop qrst uvwx yz23 0000')
  await page.locator('#recovery-new-password').fill('Nouveau-Secret-2')
  await page.locator('#recovery-confirm-password').fill('Nouveau-Secret-2')
  await page.getByRole('button', { name: 'Récupérer le coffre' }).click()
  await expect(page.getByRole('alert')).toContainText('incorrecte')

  await expect(page.locator('#recovery-key')).toHaveValue('')
  await expect(page.locator('#recovery-new-password')).toHaveValue('')
  await page.locator('#recovery-key').fill('abcd-efgh-ijkl-mnop-qrst-uvwx-yz23-4567')
  await page.locator('#recovery-new-password').fill('Exemple fictif 8')
  await page.locator('#recovery-confirm-password').fill('Exemple fictif 8')
  await page.getByRole('button', { name: 'Récupérer le coffre' }).click()
  await expect(page.getByTestId('vault-workspace')).toBeVisible()
})

test('masque le lien de récupération sans kit de secours', async ({ page }) => {
  await installTauri(page, { unlocked: false, recovery: false })
  await expect(page.getByRole('heading', { name: 'Déverrouiller Clave' })).toBeVisible()
  await expect(page.locator('#forgot-password')).toHaveCount(0)
})

test('confirme l’identité pour l’extension avec le mot de passe maître', async ({ page }) => {
  await installTauri(page)
  await expect(page.getByTestId('vault-workspace')).toBeVisible()
  const ask = (payload) => page.evaluate((value) => window.__emit('extension-verification', value), payload)
  const calls = (name) => page.evaluate((command) => window.__calls.filter((call) => call.command === command).map((call) => call.args), name)
  const panel = page.getByRole('dialog', { name: 'Confirmer votre identité' })

  await ask({ id: 1, site: 'example.com' })
  await expect(panel).toContainText('example.com')
  await panel.getByLabel('Mot de passe maître').fill('faux')
  await panel.getByRole('button', { name: 'Confirmer' }).click()
  await expect(panel.getByRole('alert')).toHaveText('Mot de passe incorrect.')
  await expect(panel.getByLabel('Mot de passe maître')).toHaveValue('')
  await panel.getByLabel('Mot de passe maître').fill('maître-fictif')
  await panel.getByLabel('Mot de passe maître').press('Enter')
  await expect(panel).toHaveCount(0)
  expect((await calls('verifier_extension')).at(-1)).toEqual({ id: 1, password: 'maître-fictif' })

  await ask({ id: 2, site: 'example.com' })
  await panel.getByRole('button', { name: 'Annuler' }).click()
  await expect(panel).toHaveCount(0)
  expect(await calls('annuler_verification_extension')).toEqual([{ id: 2 }])

  await ask({ id: 3, site: 'example.com' })
  await expect(panel).toBeVisible()
  await ask(null)
  await expect(panel).toHaveCount(0)
})

test('verrouille l’interface sur un événement système', async ({ page }) => {
  await installTauri(page)
  await expect(page.getByTestId('vault-workspace')).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.__calls.find(({ command }) => command === 'signaler_activite')?.args.delaiMs)).toBe(300_000)
  await page.evaluate(() => window.__emit('system-locked', 'session-lock'))
  await expect(page.getByRole('heading', { name: 'Déverrouiller Clave' })).toBeVisible()
})

test('règle le verrouillage système et régénère le kit de secours', async ({ page }) => {
  await installTauri(page, { wrongPdf: true })
  await page.locator('#settings-button').click()
  await page.locator('#toggle-lock-on-sleep').uncheck()
  await expect.poll(() => page.evaluate(() => window.__calls.filter((item) => item.command === 'definir_verrouillage_systeme').at(-1)?.args))
    .toEqual({ onSessionLock: true, onSleep: false })
  await expect(page.locator('#toggle-lock-on-sleep')).not.toBeChecked()

  await expect(page.locator('#recovery-kit-status')).toHaveText('Clé de récupération active')
  await page.locator('#recovery-kit-password').fill('Secret-Maitre-1')
  await page.locator('#create-recovery-kit').click()
  await expect(page.locator('#pending-kit-id')).toHaveText('kit-de-secours-A1234567890123456789.pdf')
  await expect(page.locator('#task-slot')).toContainText('Téléchargements')
  await expect(page.locator('#recovery-key-value')).toHaveCount(0)
  await expect(page.locator('#copy-recovery-key')).toHaveCount(0)
  await expect(page.getByRole('dialog', { name: 'Kit de secours' })).toContainText('L’ancien reste actif')
  await expect(page.locator('#confirm-recovery-kit')).toBeDisabled()
  await page.locator('#recovery-kit-saved').check()
  await page.locator('#confirm-recovery-kit').click()
  await expect(page.locator('#toast')).toContainText('Le PDF ne correspond pas')
  await expect(page.locator('#pending-kit-id')).toBeVisible()
  await page.locator('#confirm-recovery-kit').click()
  await expect(page.locator('#active-kit-id')).toContainText('A1234567890123456789')
  expect(await page.evaluate(() => window.__calls.filter(c => c.command === 'confirmer_cle_recuperation').map(c => c.args)))
    .toEqual([{ id: 'A1234567890123456789' }, { id: 'A1234567890123456789' }])
  await expect(page.locator('#master-password')).toBeVisible()
  await expect(page.locator('#recovery-key-value')).toHaveCount(0)
  await expect(page.locator('#toast')).toContainText('L’ancienne clé ne fonctionne plus')
})

test('partage via le serveur officiel sans configuration, ou via son propre serveur', async ({ page }) => {
  await installTauri(page)
  await page.locator('.entry-row').first().click({ button: 'right' })
  await page.locator('#entry-menu-share').click()
  await expect(page.locator('#confirm-share')).toBeVisible()
  await expect(page.locator('.share-server').first()).toHaveText('Service de partage de Clave')
  await page.locator('#confirm-share').click()
  await expect.poll(() => page.evaluate(() => window.__calls.find((item) => item.command === 'partager_acces')?.args.serveur))
    .toBe('https://clave-share.clave-share.workers.dev')
  // Lien affiché en version courte (sans la clé), copié en entier.
  await expect(page.locator('#share-link-value')).toHaveText('clave-share.clave-share.workers.dev/s/CvkvOy…')
  await page.locator('#copy-share-link').click()
  await expect.poll(() => page.evaluate(() => window.__copied)).toContain('#fQgeS3WxN9LJW1qEPNf')
  await page.locator('#close-share').click()

  await page.locator('#settings-button').click()
  await page.getByRole('button', { name: 'Partage' }).click()
  await expect(page.locator('#share-server-input')).toHaveCount(0)
  await expect(page.locator('#share-hosting-guide')).toHaveCount(0)
  await page.getByText('Options avancées').click()
  await page.locator('#toggle-share-custom').check()
  await expect(page.locator('#share-hosting-guide')).toBeVisible()
  await page.locator('#share-server-input').fill('https://partage.exemple.fr/')
  await page.locator('#save-share-server').click()
  expect(await page.evaluate(() => [localStorage.getItem('clave-share-custom'), localStorage.getItem('clave-share-server')]))
    .toEqual(['true', 'https://partage.exemple.fr'])
})

for (const essai of [false, true]) {
  test('ordinateurs Cloud, activation contrôlée et reprise ' + (essai ? 'sombre' : 'claire'), async ({ page }) => {
    await page.addInitScript(dark => localStorage.setItem('clave-dark-mode', String(dark)), essai)
    await installTauri(page, { essai })
    await page.locator('#settings-button').click()
    await page.getByRole('button', { name: 'Synchronisation', exact: true }).click()
    await page.getByRole('button', { name: 'Actualiser les ordinateurs' }).click()
    await expect(page.getByRole('button', { name: 'Vérifier la demande' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Refuser', exact: true })).toBeVisible()
    if (essai) {
      await page.evaluate(() => {
        window.dispatchEvent(new Event('online'))
        window.dispatchEvent(new Event('online'))
      })
      await expect.poll(() => page.evaluate(() => window.__calls.filter(c => c.command === 'gerer_ordinateurs_cloud').length)).toBe(2)
      await expect(page.getByText(/Synchronisation terminée/)).toHaveCount(0)
    } else {
      await expect(page.getByText(/Synchronisation désactivée/)).toBeVisible()
      await expect(page.getByRole('button', { name: 'Synchroniser maintenant' })).toHaveCount(0)
    }
    const calls = await page.evaluate(() => window.__calls.filter(c => c.command === 'gerer_ordinateurs_cloud'))
    expect(calls.map(c => c.args)).toEqual(essai ? [{ operation: 'actualiser' }, { operation: 'reprendre' }] : [{ operation: 'actualiser' }])
  })
}

for (const dark of [true, false]) {
  test('états du canal privé sans relance React en mode ' + (dark ? 'sombre' : 'clair'), async ({ page }) => {
    await page.addInitScript(value => localStorage.setItem('clave-dark-mode', String(value)), dark)
    await installTauri(page, { essai: true })
    await page.locator('#settings-button').click()
    await page.getByRole('button', { name: 'Synchronisation', exact: true }).click()
    const emit = (name, payload) => page.evaluate(([n, p]) => window.__emit(n, p), [name, payload])
    const report = { actif: true, etat: 'termine', derniere: 1800000000 }
    await emit('rapport-cloud', report)
    for (const [state, label] of [
      ['connecte', 'Abonnement en cours'], ['abonne', 'Abonnement privé actif'],
      ['reconnexion', 'Reconnexion au service temps réel'], ['distant', 'Modification distante détectée'],
    ]) {
      await emit('realtime-cloud', state)
      await expect(page.getByText(label)).toHaveCount(0)
    }
    await emit('auto-cloud', true)
    await expect(page.getByText('Synchronisation automatique en cours')).toHaveCount(0)
    await emit('auto-cloud', false)
    await expect(page.getByText('Dernière synchronisation réussie')).toBeVisible()
    await emit('realtime-cloud', 'deconnecte')
    await emit('rapport-cloud', { ...report, etat: 'acces' })
    await expect(page.getByText('Accès refusé')).toBeVisible()
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect(page.getByText('Accès refusé')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Synchroniser maintenant' })).toBeEnabled()
    expect(await page.evaluate(() => window.__calls.filter(c => c.command === 'gerer_ordinateurs_cloud'))).toEqual([])
  })
}

test('importe depuis un gestionnaire en conservant les dossiers', async ({ page }) => {
  await installTauri(page)
  await page.locator('#settings-button').click()
  await page.getByRole('button', { name: 'Sauvegarde' }).click()
  await expect(page.locator('.manager-formats')).toContainText('KeePass')
  await page.locator('#settings-import-browser').click()
  await expect(page.locator('.import-preview-category')).toHaveText(['Banques', 'Import KeePass'])
  await page.locator('#confirm-import-preview').click()
  await expect(page.getByRole('button', { name: /Banques, 1 accès/ })).toBeVisible()
})

test('annuler le nouveau kit conserve la session et ne valide aucune clé', async ({ page }) => {
  await installTauri(page)
  await page.locator('#settings-button').click()
  await page.locator('#recovery-kit-password').fill('Secret-Maitre-1')
  await page.locator('#create-recovery-kit').click()
  await page.locator('#cancel-recovery-kit').click()
  await expect(page.locator('#recovery-key-value')).toHaveCount(0)
  await expect(page.locator('#recovery-kit-status')).toHaveText('Clé de récupération active')
  expect(await page.evaluate(() => window.__calls.filter(c => c.command.endsWith('cle_recuperation')).map(c => c.command)))
    .toEqual(['creer_cle_recuperation', 'annuler_cle_recuperation'])
})

test('le changement conserve le kit sur présentation de sa clé et verrouille l’interface', async ({ page }) => {
  await installTauri(page)
  await page.locator('#settings-button').click()
  const form = page.locator('#change-master-form')
  await form.getByLabel('Mot de passe actuel').fill('Initial-1')
  await form.getByLabel('Nouveau mot de passe').fill('Suivant fictif 1')
  await form.getByLabel('Confirmer').fill('Suivant fictif 1')
  await form.getByRole('button').click()
  expect(await page.evaluate(() => window.__calls.some(c => c.command === 'changer_mot_de_passe_maitre'))).toBe(false)
  await page.locator('#change-master-kit').fill('kit-synthétique')
  await form.getByRole('button').click()
  await expect(page.locator('#master-password')).toBeVisible()
  expect(await page.evaluate(() => window.__calls.find(c => c.command === 'changer_mot_de_passe_maitre').args.cleRecuperation)).toBe('kit-synthétique')
})

test('activer la biométrie depuis les paramètres ne demande pas la clé du kit', async ({ page }) => {
  await installTauri(page, { biometryReady: true })
  await page.locator('#settings-button').click()
  await page.locator('#biometry-master').fill('Initial-1')
  await expect(page.locator('#biometry-kit')).toHaveCount(0)
  await page.locator('#enable-biometry').click()
  await expect.poll(() => page.evaluate(() => window.__calls.find(c => c.command === 'activer_biometrie')?.args.password)).toBe('Initial-1')
})

test('la révocation verrouille le coffre même si le trousseau ne répond pas', async ({ page }) => {
  await installTauri(page, { biometry: true, cleanupFailure: true })
  await page.locator('#settings-button').click()
  await page.locator('#biometry-master').fill('Initial-1')
  await page.locator('#biometry-kit').fill('kit-synthétique')
  await page.locator('#disable-biometry').click()
  await expect(page.locator('#master-password')).toBeVisible()
  await expect(page.locator('#toast')).toContainText('nettoyage du trousseau')
})

test('une réponse perdue après publication impose de contrôler le numéro actif', async ({ page }) => {
  await installTauri(page, { lostAck: true })
  await page.locator('#settings-button').click()
  await page.locator('#recovery-kit-password').fill('Secret-Maitre-1')
  await page.locator('#create-recovery-kit').click()
  await page.locator('#recovery-kit-saved').check()
  await page.locator('#confirm-recovery-kit').click()
  await expect(page.locator('#active-kit-id')).toContainText('A1234567890123456789')
  await expect(page.getByText('Génération différente. Conservez vos deux kits.')).toBeVisible()
  await expect(page.locator('#toast')).toContainText('Résultat à vérifier')
  await expect(page.locator('#pending-kit-id')).toHaveCount(0)
})
