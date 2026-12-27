// Banc jetable. Aucun DSN, port, utilisateur ou mot de passe externe accepté.
import { createRequire } from 'node:module'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'

const require = createRequire(resolve('package.json'))

export async function localDatabase(native) {
  if (!native) {
    const { PGlite } = require('@electric-sql/pglite')
    const db = new PGlite()
    return { db, close: () => db.close() }
  }
  // PostgreSQL 17 Windows uniquement. Pas de service permanent, de droits
  // trust, de fichier de mot de passe ou de journal de paramètres.
  const { Client } = require('pg')
  const bin = resolve('node_modules/@embedded-postgres/windows-x64/native/bin')
  const dir = await mkdtemp(join(tmpdir(), 'clave-registry-'))
  const host = '127.0.0.1'
  const server = createServer()
  await new Promise((ok, fail) => server.once('error', fail).listen(0, host, ok))
  const { port } = server.address()
  await new Promise(ok => server.close(ok))
  const password = randomBytes(32).toString('hex')
  const run = (exe, args) => new Promise((ok, fail) => {
    const child = spawn(join(bin, exe + '.exe'), args, {
      windowsHide: true, stdio: 'ignore', timeout: 60000,
      env: Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^PG/i.test(name))),
    })
    child.once('error', fail)
    child.once('exit', code => code === 0 ? ok() : fail(new Error(exe + ' local indisponible (' + code + ')')))
  })
  const data = join(dir, 'pg')
  const pipe = '\\\\.\\pipe\\clave-test-' + randomBytes(16).toString('hex')
  const prompt = createServer(socket => socket.end(password + '\n'))
  await new Promise((ok, fail) => prompt.once('error', fail).listen(pipe, ok))
  try {
    await run('initdb', ['-D', data, '-U', 'test_registry', '-A', 'scram-sha-256',
      '--pwfile=' + pipe, '--no-locale', '--encoding=UTF8'])
  } finally {
    prompt.close()
  }
  const clients = []
  const close = async () => {
    await Promise.allSettled(clients.map(client => client.end()))
    await run('pg_ctl', ['-D', data, '-w', 'stop', '-m', 'fast'])
  }
  const connect = async () => {
    const client = new Client({ host, port, password, user: 'test_registry', database: 'postgres',
      ssl: false, connectionTimeoutMillis: 5000, statement_timeout: 10000 })
    await client.connect()
    clients.push(client)
    return { query: client.query.bind(client), exec: client.query.bind(client) }
  }
  await run('pg_ctl', ['-D', data, '-l', join(dir, 'postgres.log'), '-w', 'start', '-o',
    '-h ' + host + ' -p ' + port + ' -c log_min_error_statement=panic -c log_parameter_max_length_on_error=0'])
  try {
    return { db: await connect(), connect, close }
  } catch (error) {
    await close()
    throw error
  }
}
