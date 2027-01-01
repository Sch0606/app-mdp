// Le cadre public réutilise la page isolée de Clave, sans serveur local.
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const site = process.env.CLAVE_TURNSTILE_SITE_KEY
if (!/^0x[A-Za-z0-9_-]{16,128}$/.test(site || '')) throw new Error('Clé de site Turnstile invalide.')
const source = new URL('../src-tauri/src/cloud/portal/', import.meta.url)
const folder = await mkdtemp(join(tmpdir(), 'clave-verification-'))
const assets = join(folder, 'public')
await mkdir(assets)
const origin = 'https://portail.clave.fr'
const html = await readFile(new URL('turnstile.html', source), 'utf8')
if (!html.includes('SITE_KEY') || !html.includes('PARENT_ORIGIN')) throw new Error('Modèle Turnstile inattendu.')
await writeFile(join(assets, 'turnstile.html'), html.replace('SITE_KEY', site).replace('PARENT_ORIGIN', origin))
await copyFile(new URL('turnstile.js', source), join(assets, 'turnstile.js'))
await writeFile(join(assets, '_headers'), `/*
  Cache-Control: no-store
  Content-Security-Policy: default-src 'none'; script-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; connect-src https://challenges.cloudflare.com; style-src 'unsafe-inline'; frame-ancestors ${origin}; base-uri 'none'; form-action 'none'
  Referrer-Policy: no-referrer
  X-Content-Type-Options: nosniff
  Permissions-Policy: camera=(), microphone=(), geolocation=()
`)
const config = join(folder, 'wrangler.json')
await writeFile(config, JSON.stringify({
  name: 'clave-verification', compatibility_date: '2025-11-01', workers_dev: false,
  routes: [{ pattern: 'verification.clave.fr', custom_domain: true }],
  assets: { directory: './public' }, observability: { enabled: false },
}))
console.log(config)
