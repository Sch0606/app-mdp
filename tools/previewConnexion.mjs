import { spawnSync } from 'node:child_process'

// Vite ne reçoit que la demande d’ouverture. L’inscription et la fiche
// passent par la même instance native, y compris si le coffre est verrouillé.
const response = await fetch('http://127.0.0.1:1420/__clave/preview', {
  method: 'POST',
  headers: { 'X-Clave-Preview': 'connexion' },
  redirect: 'error',
  signal: AbortSignal.timeout(3000),
}).catch(error => {
  if (error.cause?.code !== 'ECONNREFUSED') throw error
})

console.log('Inscription réelle à Clave Cloud. Aucun e-mail ne sera envoyé à l’ouverture.')
if (!response) {
  console.log('Démarrage de Clave. Gardez ce terminal ouvert pendant l’essai.')
  const result = spawnSync(process.execPath, ['tools/tauri.cjs', 'dev'], {
    stdio: 'inherit',
    env: { ...process.env, CLAVE_DEMO_CONNEXION: '1' },
  })
  if (result.error) throw result.error
  process.exitCode = result.status ?? 1
} else if (response.status === 204 && response.headers.get('X-Clave-Preview') === 'connexion') {
  console.log('Ouverture du formulaire depuis Clave. La session d’essai dure 15 minutes.')
} else {
  console.error('Clave n’est pas encore prêt. Attendez la fin du démarrage ou arrêtez pnpm web:dev, puis relancez pnpm demo:connexion.')
  process.exitCode = 1
}
