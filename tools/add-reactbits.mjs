#!/usr/bin/env node
// Importe un composant React Bits (variante JS + CSS) dans src/components/ui/reactbits/<Nom>/.
//
//   pnpm ui:add SpotlightCard            importe un composant
//   pnpm ui:add Dock Stepper --dry-run   affiche ce qui serait écrit, sans rien écrire
//   pnpm ui:add CountUp --force          remplace une copie existante (perd les adaptations locales)
//
// Garanties :
// - n'écrit que dans src/components/ui/reactbits/<Nom>/, jamais ailleurs (les chemins du
//   registre sont réduits à leur nom de fichier) ;
// - écriture atomique : tout est écrit dans un dossier temporaire, puis renommé ;
// - refuse d'écraser une copie existante sans --force, car ces fichiers portent des
//   adaptations commentées « Adaptation Clave » ;
// - signale les dépendances npm déclarées et les imports d'icônes à convertir vers components/ui/icons.js.

import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const TARGET_ROOT = join(ROOT, 'src', 'components', 'ui', 'reactbits')
const REGISTRY = 'https://reactbits.dev/r'
const NAME = /^[A-Z][A-Za-z0-9]{1,48}$/
const ALLOWED_EXT = /\.(jsx|js|css)$/

const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const force = args.includes('--force')
const names = args.filter((arg) => !arg.startsWith('--'))

if (!names.length) {
  console.error('Usage : pnpm ui:add <NomDuComposant> [...] [--dry-run] [--force]')
  process.exit(2)
}

async function installed() {
  const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'))
  return new Set(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }))
}

async function fetchComponent(name) {
  const url = `${REGISTRY}/${name}-JS-CSS.json`
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${name} : le registre répond ${response.status} (${url}).`)
  const item = await response.json()
  if (!Array.isArray(item.files) || !item.files.length) throw new Error(`${name} : réponse du registre sans fichiers.`)
  const files = item.files.map((file) => {
    const fileName = basename(String(file.path || ''))
    if (!ALLOWED_EXT.test(fileName) || typeof file.content !== 'string') {
      throw new Error(`${name} : fichier inattendu dans le registre (${file.path}).`)
    }
    return { name: fileName, content: file.content.replace(/\r\n/g, '\n') }
  })
  return { files, dependencies: item.dependencies || [] }
}

async function addComponent(name, have) {
  if (!NAME.test(name)) throw new Error(`« ${name} » n'est pas un nom de composant (PascalCase attendu).`)
  const target = join(TARGET_ROOT, name)
  if (existsSync(target) && !force) {
    throw new Error(`${name} existe déjà dans ${target}. Relancez avec --force pour le remplacer (adaptations locales perdues).`)
  }

  const { files, dependencies } = await fetchComponent(name)
  const missing = dependencies
    .map((spec) => spec.replace(/@[^@/]*$/, ''))
    .filter((dep) => !have.has(dep) && !dep.startsWith('@hugeicons/') && dep !== 'react-dom')
  const iconFiles = files.filter((file) => file.content.includes('@hugeicons/')).map((file) => file.name)

  console.log(`\n${name}`)
  files.forEach((file) => console.log(`  ${dryRun ? 'écrirait' : 'écrit'} src/components/ui/reactbits/${name}/${file.name}`))
  if (missing.length) console.log(`  dépendances à installer : pnpm add ${missing.join(' ')}`)
  if (iconFiles.length) console.log(`  à adapter : remplacer @hugeicons par components/ui/icons.js dans ${iconFiles.join(', ')}`)
  if (dryRun) return

  const temp = `${target}.tmp-${process.pid}`
  await rm(temp, { recursive: true, force: true })
  await mkdir(temp, { recursive: true })
  for (const file of files) await writeFile(join(temp, file.name), file.content, 'utf8')
  if (existsSync(target)) await rm(target, { recursive: true })
  await rename(temp, target)
}

const have = await installed()
let failed = false
for (const name of names) {
  try {
    await addComponent(name, have)
  } catch (error) {
    failed = true
    console.error(`\n✗ ${error.message}`)
  }
}
if (!dryRun && !failed) {
  console.log('\nÉtape suivante : créer un adaptateur dans src/components/ui/ et l’exporter depuis index.js (voir AGENTS.md).')
}
// exitCode plutôt que process.exit() : sous Windows, quitter avant la fermeture des sockets de fetch fait planter libuv.
process.exitCode = failed ? 1 : 0
