const mode = process.argv[2]
const syncDemo = mode === 'sync' || mode === 'sync-bouton'
// Ces démos restent dans le coffre fictif du navigateur.
const browserOnly = syncDemo || mode === 'nouveau'
if (!browserOnly && !['maj', 'nouveautes'].includes(mode)) throw new Error('Aperçu inconnu.')

// Priorité à la fenêtre de développement, puis à une démo déjà ouverte.
async function sendPreview(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/__clave/preview`, {
      method: 'POST',
      headers: { 'X-Clave-Preview': mode },
      redirect: 'error',
      signal: AbortSignal.timeout(1500),
    })
    return response.status === 204 && response.headers.get('X-Clave-Preview') === mode
  } catch {
    return false
  }
}

if (!browserOnly && (await sendPreview(1420) || await sendPreview(1421))) {
  console.log('Aperçu envoyé. Il s’affiche dans le coffre déverrouillé.')
} else {
  const { createServer } = await import('vite')
  const open = `/?demo=${mode}`
  const server = await createServer({ server: { port: 1421, strictPort: false, open } })
  await server.listen()
  console.log(`Aperçu dans le navigateur · ${new URL(open, server.resolvedUrls.local[0])}`)
  if (mode === 'nouveau') console.log('Premier lancement fictif. Actualisez la page pour recommencer.')
  if (mode === 'sync') console.log('Saisissez le code fictif 000042. Actualisez la page pour recommencer.')
  if (mode === 'sync-bouton') console.log('Coffre fictif déjà associé. Cliquez sur Synchronisation au-dessus de Paramètres ou modifiez un favori pour voir l’état changer.')
  console.log('Ctrl+C pour arrêter la démo.')
}
