import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// Le canal de développement ne transmet que le nom de l’aperçu à afficher.
function updatePreview() {
  return {
    name: 'clave-update-preview',
    apply: 'serve',
    configureServer(server) {
      const windows = new WeakSet()
      const desktops = new WeakSet()
      let signup = process.env.CLAVE_DEMO_CONNEXION === '1'
      server.ws.on('clave:connexion-ready', (_, client) => {
        desktops.add(client.socket)
        if (signup) {
          signup = false
          client.send('clave:connexion', {})
        }
      })
      server.ws.on('clave:preview-ready', (_, client) => windows.add(client.socket))
      server.middlewares.use('/__clave/preview', (request, response) => {
        const mode = request.headers['x-clave-preview']
        if (request.method !== 'POST' || request.headers.origin || request.socket.remoteAddress !== '127.0.0.1'
          || !['maj', 'nouveautes', 'connexion'].includes(mode)) {
          response.writeHead(403).end()
          return
        }
        const recipients = mode === 'connexion' ? desktops : windows
        const clients = [...server.ws.clients].filter(client => recipients.has(client.socket))
        for (const client of clients) {
          if (mode === 'connexion') client.send('clave:connexion', {})
          else client.send('clave:preview', mode)
        }
        response.writeHead(clients.length ? 204 : 404, { 'X-Clave-Preview': mode }).end()
      })
    },
  }
}

export default defineConfig({
  root: 'src',
  plugins: [react(), updatePreview()],
  build: {
    outDir: '../dist',
    emptyOutDir: true,
  },
  server: {
    host: '127.0.0.1',
    port: 1420,
    strictPort: true,
    fs: {
      strict: true,
      allow: ['src', 'node_modules'].map((dir) => fileURLToPath(new URL(dir, import.meta.url))),
      deny: ['.env', '.env.*', '**/.git/**', '**/*.{pem,key,p12,pfx,clave,clave-backup,breaches}', '**/{passwords,auth,autofill}.json', '**/auth.pending', '**/*kit-de-secours*.pdf', '**/clave-backup-*.json'],
    },
  },
})
