import test from 'node:test'
import assert from 'node:assert/strict'
import { canResume, cloudSyncStatus, profileCloudStatus } from '../../src/lib/cloudSyncStatus.js'

const report = { actif: true, etat: 'termine', derniere: new Date(2026, 11, 27, 8, 3).getTime() / 1000 }

test('le profil distingue la connexion au compte de la synchronisation du coffre', () => {
  const account = { connected: true, status: 'connecte_persistant' }
  const state = report => profileCloudStatus(account, { report, indicator: cloudSyncStatus({ report }) })
  assert.equal(state(null).label, 'Vérification en cours…')
  assert.equal(state({ compte: 'facteur_requis' }).label, 'Cloud inactif')
  assert.equal(state({ ...report, suspendu: true }).label, 'Cloud en pause')
  assert.equal(state({ ...report, etat: 'acces' }).label, 'Cloud à vérifier')
  assert.equal(state(report).label, 'Cloud actif')
  assert.equal(state(report).notice, 'À jour · 08:03')
  assert.equal(profileCloudStatus({ status: 'deconnecte' }, { report }).label, 'Cloud inactif')
  assert.equal(profileCloudStatus({ status: 'expire' }, { report }).label, 'Cloud inactif')
})

test('seul un coffre lié affiche la dernière synchronisation confirmée', () => {
  assert.equal(cloudSyncStatus({}), null)
  assert.equal(cloudSyncStatus({ report: { actif: false, etat: 'inactif' } }), null)
  assert.equal(cloudSyncStatus({ report, channel: 'abonne' }).label, 'À jour · 08:03')
  assert.equal(cloudSyncStatus({ report: { actif: true, etat: 'initialisation' } }).label, 'Connexion…')
  assert.equal(cloudSyncStatus({ report, busy: true }).label, 'En cours…')
  assert.equal(cloudSyncStatus({ report, offline: true }).label, 'Hors ligne')
  assert.equal(cloudSyncStatus({ report, channel: 'indisponible' }).label, 'Reconnexion…')
  assert.equal(cloudSyncStatus({ report, error: 'Lecture impossible' }).kind, 'error')
})

test('les avertissements pour un nouvel ordinateur ne masquent pas la synchronisation du coffre', () => {
  for (const etat of ['association_indisponible', 'ouverture_requise']) {
    const synced = { ...report, etat }
    assert.deepEqual(cloudSyncStatus({ report: synced }), { kind: 'ready', label: 'À jour · 08:03' })
    assert.equal(cloudSyncStatus({ report: { actif: true, etat } }).label, 'À jour')
    assert.equal(cloudSyncStatus({ report: synced, offline: true }).label, 'Hors ligne')
    assert.equal(cloudSyncStatus({ report: { ...synced, attente: true } }).label, 'En attente')
    assert.equal(cloudSyncStatus({ report: synced, error: 'Lecture impossible' }).kind, 'error')
  }
  assert.equal(cloudSyncStatus({ report: { actif: false, etat: 'indisponible' } }).label, 'À vérifier')
})

test('la barre latérale distingue le compte, le trousseau du Mac et la liaison du coffre', () => {
  const account = compte => cloudSyncStatus({ report: { compte }, channel: 'deconnecte' })
  for (const status of ['deconnecte', 'deconnecte_nettoyage_en_attente', 'non_configure']) {
    assert.equal(account(status), null)
  }
  assert.equal(account('en_attente').label, 'En attente')
  assert.equal(account('facteur_requis').label, 'À configurer')
  assert.equal(account('expire').label, 'Session expirée')
  for (const status of ['effacement_incomplet', 'reprise_bloquee', 'indisponible', 'reconnexion_requise']) {
    assert.equal(account(status).label, 'À vérifier')
  }
  assert.equal(cloudSyncStatus({ report: { etat: 'trousseau_mac' } }).label, 'À configurer')
  assert.equal(cloudSyncStatus({ report: { etat: 'trousseau', actif: false } }).label, 'À vérifier')
})

test('une publication incertaine ou en attente ne reprend pas l’heure du dernier succès', () => {
  for (const next of [{ attente: true }, { etat: 'incertain' }, { etat: 'conflit' }]) {
    const pending = { ...report, ...next }
    assert.equal(cloudSyncStatus({ report: pending }).label, 'En attente')
    assert.equal(canResume(pending), true)
  }
})

test('la pause et les erreurs bloquantes priment sur les événements du réseau', () => {
  const paused = { ...report, actif: false, suspendu: true, etat: 'suspendu' }
  assert.equal(cloudSyncStatus({ report: paused, offline: true }).label, 'En pause')
  assert.equal(canResume(paused), false)
  for (const etat of ['session', 'acces', 'corrompu', 'stockage', 'taille', 'erreur']) {
    const stopped = { ...report, etat }
    assert.equal(canResume(stopped), false)
    assert.equal(cloudSyncStatus({ report: stopped, channel: 'deconnecte' }).kind, 'error')
  }
})
