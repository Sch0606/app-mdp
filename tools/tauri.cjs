// Cargo hérite de l’environnement de Tauri, pas de celui du serveur Vite.
if (process.argv[2] === 'dev') {
  process.env.CLAVE_CLOUD_RECOVERY_OTP = '1'
  process.env.CLAVE_REQUIRE_CLOUD = '1'
}

require('@tauri-apps/cli/tauri.js')
