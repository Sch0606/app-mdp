import { loadSnapshot } from '../state/vaultReducer.js'

export async function refreshVaultFromExternalChange({ phase, invoke, dispatch, isCurrent = () => true }) {
  if (phase !== 'unlocked') return false

  const data = await invoke('charger')
  if (!isCurrent()) return false
  dispatch(loadSnapshot(data))
  return true
}
