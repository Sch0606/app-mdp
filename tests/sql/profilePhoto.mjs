// Exécuter depuis le répertoire temporaire contenant PGlite.
import { readFile } from 'node:fs/promises'
import { installGateway } from './gatewaySchema.mjs'
import { localDatabase } from './localDatabase.mjs'

const { db, close, connect } = await localDatabase(process.argv[2] === 'postgres')
try {
  await installGateway(db, connect)
  await db.exec(await readFile(new URL('./profilePhoto.sql', import.meta.url), 'utf8'))
  console.log('Photo de profil vérifiée sur deux comptes et trois sessions.')
} finally {
  await close()
}
