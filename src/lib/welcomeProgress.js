// Configuration laissée en suspens. Ce repère ne contient aucune donnée du coffre : il
// sert seulement à proposer « Continuer la configuration » dans Paramètres › À propos.
const KEY = 'clave-setup-pending'

export const setupPending = () => localStorage.getItem(KEY) === 'true'
export const markSetupPending = () => localStorage.setItem(KEY, 'true')
export const clearSetupPending = () => localStorage.removeItem(KEY)
