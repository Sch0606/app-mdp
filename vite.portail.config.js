import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'

// Seule la clé publiable de Supabase peut être intégrée au site.
const publishable = process.env.CLAVE_SUPABASE_PUBLISHABLE_KEY || ''
if ((publishable || process.env.CLAVE_PORTAIL_PUBLIC === '1') && !/^sb_publishable_[A-Za-z0-9_-]{16,128}$/.test(publishable)) {
  throw new Error('Clé publiable Supabase absente ou invalide pour le portail.')
}

// Site indépendant de la WebView. Seules les ressources du portail sont servies.
export default defineConfig({
  define: { 'import.meta.env.CLAVE_WEB_KEY': JSON.stringify(publishable) },
  root: 'src/portail',
  base: './',
  publicDir: 'static',
  plugins: [react(), {
    name: 'embleme-clave',
    generateBundle() {
      const source = readFileSync(new URL('./src/public/clave.svg', import.meta.url))
      this.emitFile({ type: 'asset', fileName: 'clave.svg', source })
    },
  }],
  build: {
    outDir: '../../dist/portail',
    emptyOutDir: true,
    assetsInlineLimit: 1024 * 1024,
    rollupOptions: {
      // Le serveur local de Clave n’embarque qu’un script et une feuille de style.
      output: { codeSplitting: false, entryFileNames: 'portail.js', assetFileNames: 'portail.[ext]' },
    },
  },
})
