// Mode d'apparence automatique : thème clair le jour, sombre la nuit.
export const DAY_START_HOUR = 7
export const NIGHT_START_HOUR = 19

export function isNightTime(date = new Date()) {
  const hour = date.getHours()
  return hour < DAY_START_HOUR || hour >= NIGHT_START_HOUR
}

export function resolveDarkMode({ autoTheme, darkMode }, date = new Date()) {
  return autoTheme ? isNightTime(date) : darkMode
}

// Délai avant le prochain changement de thème (7 h ou 19 h).
export function msUntilNextSwitch(date = new Date()) {
  const next = new Date(date)
  next.setSeconds(0, 0)
  next.setMinutes(0)
  const hour = date.getHours()
  if (hour < DAY_START_HOUR) next.setHours(DAY_START_HOUR)
  else if (hour < NIGHT_START_HOUR) next.setHours(NIGHT_START_HOUR)
  else { next.setDate(next.getDate() + 1); next.setHours(DAY_START_HOUR) }
  return Math.max(1000, next.getTime() - date.getTime())
}
