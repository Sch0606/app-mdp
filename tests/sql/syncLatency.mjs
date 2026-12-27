// Deux interfaces compilées, servies en mémoire. Seul l’ajout est chronométré
// depuis le clic. Le reste du scénario mesure les écritures de coffre à coffre.
import { chromium } from '@playwright/test'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'

function bridge() {
  const listeners = new Map()
  let snapshot = { categories: { A: [] }, tags: [], tagColors: {} }
  window.__TAURI__ = {
    core: { invoke: async (command, args) => {
      switch (command) {
        case 'auth_status': return { configured: true, unlocked: true, recovery_configured: true }
        case 'charger': return snapshot
        case 'statut_cloud': return 'pret'
        case 'gerer_ordinateurs_cloud': return { coffre: { actif: true, etat: 'termine' } }
        case 'ajouter': {
          if (args.categorie !== 'A' || args.mdp !== 'mdp-fictif-123' || args.plateforme !== 'Mesure') {
            throw new Error('Données de test inattendues.')
          }
          window.saved = args.plateforme
          return new Promise(resolve => { window.complete = resolve })
        }
      }
    } },
    event: { listen: async (name, handler) => {
      listeners.set(name, handler)
      return () => { if (listeners.get(name) === handler) listeners.delete(name) }
    } },
    updater: { check: async () => null },
  }
  window.receive = async data => {
    snapshot = data
    await listeners.get('vault-changed')({ payload: 'cloud' })
  }
}

async function openVault(browser) {
  const page = await browser.newPage({ reducedMotion: 'reduce', viewport: { width: 1360, height: 900 } })
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    const path = url.pathname === '/' ? '/index.html' : url.pathname
    if (url.origin !== 'http://127.0.0.1' || !/^\/(index\.html|clave\.svg|assets\/[\w.-]+)$/.test(path)) {
      return route.abort()
    }
    return route.fulfill({ path: fileURLToPath(new URL('../../dist' + path, import.meta.url)) })
  })
  await page.addInitScript(bridge)
  await page.goto('http://127.0.0.1/')
  await page.locator('.sync-indicator[data-state=ready]').waitFor()
  return page
}

export async function openWindows() {
  const browser = await chromium.launch()
  try {
    const [source, target] = await Promise.all([openVault(browser), openVault(browser)])
    await source.locator('#new-access').click()
    await source.locator('#plateforme').fill('Mesure')
    await source.locator('#mdp').fill('mdp-fictif-123')
    let start
    return {
      async save() {
        start = await source.getByRole('button', { name: 'Enregistrer', exact: true }).evaluate(button => {
          const time = performance.timeOrigin + performance.now()
          button.click()
          return time
        })
        return source.evaluate(() => window.saved)
      },
      async receive(snapshot) {
        await source.evaluate(() => window.complete())
        const end = await target.evaluate(async data => {
          await window.receive(data)
          const deadline = performance.now() + 5000
          while (performance.now() < deadline) {
            await new Promise(requestAnimationFrame)
            const row = document.querySelector('[aria-label="Afficher Mesure"]')?.closest('.entry-row')
            if (row?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) {
              return performance.timeOrigin + performance.now()
            }
          }
          throw new Error('L’accès reçu ne s’affiche pas.')
        }, snapshot)
        return end - start
      },
      close: () => browser.close(),
    }
  } catch (error) {
    await browser.close()
    throw error
  }
}

// Le transport Supabase reste exclusivement dans Rust. Les deux fenêtres
// ne reçoivent ni session, ni adresse du compte, ni données d’authentification.
if (process.argv[2] === '--hosted-ui') {
  const lines = createInterface({ input: process.stdin })
  let windows
  try {
    for await (const line of lines) {
      if (line === 'clic') {
        windows = await openWindows()
        process.stdout.write(await windows.save() + '\n')
      } else {
        const ms = await windows.receive(JSON.parse(line).affichage)
        process.stdout.write(ms + '\n')
        break
      }
    }
  } finally {
    lines.close()
    process.stdin.pause()
    await windows?.close()
  }
}
