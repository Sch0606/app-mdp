import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  root: 'src',
  plugins: [react()],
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
