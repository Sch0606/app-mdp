// Le décompte survit à la navigation dans la fenêtre. Aucune écriture sur disque.
const deadlines = new Map()
const delay = 60_000

export function startResendDelay(email) {
  const key = email.trim().toLowerCase()
  const until = Date.now() + delay
  deadlines.set(key, until)
  setTimeout(() => {
    if (deadlines.get(key) === until) deadlines.delete(key)
  }, delay)
}

export function remainingResendSeconds(email) {
  const until = deadlines.get(email.trim().toLowerCase()) ?? 0
  return Math.max(0, Math.ceil((until - Date.now()) / 1000))
}
