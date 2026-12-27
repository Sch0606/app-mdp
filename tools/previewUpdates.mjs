const mode = process.argv[2]
if (!['maj', 'nouveautes'].includes(mode)) throw new Error('Choisissez « maj » ou « nouveautes ».')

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

if (await sendPreview(1420) || await sendPreview(1421)) {
  console.log('Aperçu envoyé. Il s’affiche dans le coffre déverrouillé.')
} else {
  const { createServer } = await import('vite')
  const open = `/?demo=${mode}`
  const server = await createServer({ server: { port: 1421, strictPort: false, open } })
  await server.listen()
  console.log(`Aperçu dans le navigateur · ${new URL(open, server.resolvedUrls.local[0])}`)
  console.log('Ctrl+C pour arrêter la démo.')
}
