// Installation manuelle, tant que l’extension n’est pas publiée sur le Chrome Web Store.
// Textes communs au premier lancement et au guide des paramètres.
export const browsers = [{ value: 'chrome', label: 'Chrome' }, { value: 'edge', label: 'Edge' }]

const details = {
  chrome: { address: 'chrome://extensions', place: 'en haut à droite de la page', button: 'Cliquez sur « Charger l’extension non empaquetée »' },
  edge: { address: 'edge://extensions', place: 'dans le menu de gauche de la page', button: 'Cliquez sur le bouton qui charge une extension décompressée (« Load unpacked » en anglais)' },
}

export function installSteps(browser) {
  const { address, place, button } = details[browser]
  return [
    { id: 'folder', title: 'Préparez le dossier de l’extension', text: 'Clave crée le dossier dans vos Documents et vous le montre. Ne le supprimez pas ensuite : le navigateur en a besoin.' },
    { id: 'page', title: 'Ouvrez la page des extensions', text: 'Copiez cette adresse, collez-la dans la barre d’adresse du navigateur, puis appuyez sur Entrée.', address },
    { id: 'developer', title: 'Activez le mode développeur', text: `L’interrupteur se trouve ${place}. Laissez-le activé ensuite : sans lui, le navigateur désactive l’extension.` },
    { id: 'load', title: 'Ajoutez le dossier', text: `${button}, ouvrez vos Documents et choisissez le dossier « Clave - Extension navigateur ».` },
    { id: 'link', title: 'Reliez l’extension à Clave', text: 'Copiez le code de liaison. Sur la carte Clave du navigateur, cliquez sur « Détails », puis sur « Options d’extension ». Collez le code et cliquez sur « Enregistrer et tester ».' },
  ]
}
