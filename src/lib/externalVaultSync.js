export async function refreshVaultFromExternalChange({ phase, invoke, dispatch, isCurrent = () => true }) {
  if (phase !== 'unlocked') return false

  const categories = await invoke('charger')
  if (!isCurrent()) return false
  dispatch({ type: 'load', categories })
  return true
}
