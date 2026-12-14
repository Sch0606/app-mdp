const MAX_BODY_BYTES = 16 * 1024

export class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

export async function readJson(request) {
  const declared = Number(request.headers.get('content-length') || 0)
  if (declared > MAX_BODY_BYTES) throw new HttpError(413, 'Requête trop volumineuse.')
  const reader = request.body?.getReader()
  if (!reader) throw new HttpError(400, 'Requête vide.')
  const decoder = new TextDecoder()
  let size = 0
  let text = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > MAX_BODY_BYTES) {
        await reader.cancel()
        throw new HttpError(413, 'Requête trop volumineuse.')
      }
      text += decoder.decode(value, { stream: true })
    }
    text += decoder.decode()
  } finally {
    reader.releaseLock()
  }
  try {
    return JSON.parse(text || 'null')
  } catch (_) {
    throw new HttpError(400, 'JSON invalide.')
  }
}

/** La création et la lecture nécessitent un limiteur de débit opérationnel. */
export async function allowed(limiter, request) {
  if (!limiter) throw new HttpError(503, 'Limitation de débit indisponible.')
  const key = request.headers.get('cf-connecting-ip') || 'unknown'
  try {
    const { success } = await limiter.limit({ key })
    return success
  } catch (_) {
    throw new HttpError(503, 'Limitation de débit indisponible.')
  }
}
