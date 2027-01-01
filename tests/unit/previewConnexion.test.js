import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import config from '../../vite.config.js'

test('demo:connexion attend Clave, ouvre une seule fois au démarrage puis accepte une nouvelle demande locale', () => {
  const ws = new EventEmitter()
  const opened = []
  const desktop = { socket: {}, send: (...args) => opened.push(args) }
  const demo = { socket: {}, send: () => assert.fail('Le coffre fictif a reçu une demande réelle.') }
  ws.clients = new Set([demo, desktop])
  let handler
  const previous = process.env.CLAVE_DEMO_CONNEXION
  try {
    process.env.CLAVE_DEMO_CONNEXION = '1'
    config.plugins.find(plugin => plugin.name === 'clave-update-preview').configureServer({
      ws, middlewares: { use(path, callback) {
        assert.equal(path, '/__clave/preview')
        handler = callback
      } },
    })
  } finally {
    if (previous === undefined) delete process.env.CLAVE_DEMO_CONNEXION
    else process.env.CLAVE_DEMO_CONNEXION = previous
  }
  function request(origin) {
    let status
    handler({
      method: 'POST', socket: { remoteAddress: '127.0.0.1' },
      headers: { 'x-clave-preview': 'connexion', origin },
    }, { writeHead(code) { status = code; return { end() {} } } })
    return status
  }
  ws.emit('clave:preview-ready', {}, demo)
  assert.equal(request(), 404)
  ws.emit('clave:connexion-ready', {}, desktop)
  ws.emit('clave:connexion-ready', {}, desktop)
  assert.equal(request('https://example.invalid'), 403)
  assert.deepEqual(opened, [['clave:connexion', {}]])
  assert.equal(request(), 204)
  assert.deepEqual(opened, [['clave:connexion', {}], ['clave:connexion', {}]])
})
