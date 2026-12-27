import assert from 'node:assert/strict'
import test from 'node:test'
import { installedRelease, isUpgrade, markReleaseSeen, rememberUpdate, updateErrorMessage } from '../../src/lib/updates.js'

function installStorage(t) {
  const data = new Map()
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) },
  })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else delete globalThis.localStorage
  })
}

test('distingue la mise à niveau du redémarrage et du retour à une version antérieure', () => {
  assert.equal(isUpgrade('0.9.9', '0.10.0'), true)
  assert.equal(isUpgrade('1.0.0-rc.2', '1.0.0'), true)
  assert.equal(isUpgrade('1.0.0', '1.0.0+build.2'), false)
  assert.equal(isUpgrade('1.0.0', '1.0.0-beta.1'), false)
  assert.equal(isUpgrade('1.1.0', '1.0.0'), false)
  assert.equal(isUpgrade('inconnu', '1.0.0'), false)
})

test('une première configuration ne présente pas les notes comme une mise à jour', (t) => {
  installStorage(t)
  assert.equal(installedRelease('1.0.0', false, 'Première version').unread, false)
  assert.equal(installedRelease('1.0.0', true, 'Première version').unread, false)
})

test('les notes embarquées couvrent aussi la première mise à jour depuis une ancienne installation', (t) => {
  installStorage(t)
  assert.equal(installedRelease('1.0.0', true, 'Notes incluses').unread, true)
  markReleaseSeen('1.0.0')
  assert.equal(installedRelease('1.0.0', true, 'Notes incluses').unread, false)
})

test('regroupe les versions manquées par ordre décroissant, sans doublons ni version future', (t) => {
  installStorage(t)
  const archive = {
    '0.4.2': 'Déjà lu',
    '0.4.3': 'Codes',
    '0.4.11': 'Plus tard',
    '0.4.9': 'Recherche',
    '0.4.10': 'Version actuelle',
  }
  markReleaseSeen('0.4.2')
  const read = () => installedRelease('0.4.10', true, 'Notes publiées', archive)
  const release = read()
  assert.equal(release.notes, 'Notes publiées')
  assert.equal(release.unread, true)
  assert.deepEqual(release.missed, [
    { version: '0.4.9', notes: 'Recherche' },
    { version: '0.4.3', notes: 'Codes' },
  ])
  assert.deepEqual(read(), release)
  markReleaseSeen(release.version)
  assert.deepEqual(read().missed, [])
  assert.equal(installedRelease('0.4.9', true, '', archive).unread, false)
  assert.equal(read().unread, false)
})

test('sans numéro mémorisé, seul un coffre existant reçoit les versions précédentes', (t) => {
  installStorage(t)
  const archive = { '0.4.2': 'Cloud', '0.4.3': 'Codes' }
  const read = configured => installedRelease('0.4.3', configured, '', archive)
  assert.equal(read(true).notes, 'Codes')
  assert.deepEqual(read(true).missed, [{ version: '0.4.2', notes: 'Cloud' }])
  assert.equal(read(false).unread, false)
  assert.equal(read(true).unread, false)
  assert.deepEqual(read(true).missed, [])
})

test('repart de la dernière installation à chaque saut de versions', (t) => {
  installStorage(t)
  const archive = Object.fromEntries([2, 3, 4, 5, 6, 7].map(n => [`0.4.${n}`, `Notes ${n}`]))
  function upgrade(version) {
    const release = installedRelease(version, true, '', archive)
    assert.equal(release.unread, true)
    markReleaseSeen(version)
    return [release, ...release.missed].map(item => item.notes)
  }
  assert.deepEqual(upgrade('0.4.3'), ['Notes 3', 'Notes 2'])
  assert.deepEqual(upgrade('0.4.4'), ['Notes 4'])
  assert.deepEqual(upgrade('0.4.7'), ['Notes 7', 'Notes 6', 'Notes 5'])
})

test('ne reprend les notes du manifeste que pour la version réellement installée', (t) => {
  installStorage(t)
  markReleaseSeen('1.0.0')
  rememberUpdate({ version: '1.1.0', rawJson: { notes: 'Nouveau filtre' } })
  assert.deepEqual(installedRelease('1.0.0', true), { version: '1.0.0', unread: false, notes: '', missed: [] })
  assert.equal(installedRelease('1.1.0', true).notes, 'Nouveau filtre')
  assert.equal(installedRelease('1.1.0', true, 'Notes intégrées').notes, 'Notes intégrées')
  assert.equal(installedRelease('1.2.0', true).notes, '')
  rememberUpdate(null)
  assert.equal(installedRelease('1.1.0', true).notes, '')
})

test('une coupure réseau n’est pas présentée comme « aucune mise à jour »', () => {
  const offline = updateErrorMessage(new Error('error sending request for url (https://github.com/x/releases/latest/download/latest.json)'))
  assert.match(offline, /injoignable/)
})

test('un manifeste absent signifie qu’aucune version n’est publiée', () => {
  assert.equal(updateErrorMessage('Could not fetch a valid release JSON from the remote'), 'Aucune mise à jour publiée pour le moment.')
  assert.equal(updateErrorMessage(new Error('404 Not Found')), 'Aucune mise à jour publiée pour le moment.')
})

test('les autres erreurs restent lisibles', () => {
  assert.equal(updateErrorMessage(new Error('Signature invalide.')), 'Signature invalide.')
  assert.match(updateErrorMessage(null), /indisponible/)
})
