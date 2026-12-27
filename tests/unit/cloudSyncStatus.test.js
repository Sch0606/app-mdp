import test from 'node:test'
import assert from 'node:assert/strict'
import { canResume, cloudSyncStatus } from '../../src/lib/cloudSyncStatus.js'

const report = { actif: true, etat: 'termine', derniere: new Date(2026, 11, 27, 8, 3).getTime() / 1000 }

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
