// Seule la miniature recadrée est conservée, sans les métadonnées de l’original.
export async function prepareProfilePhoto(file) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    throw new Error('Choisissez une photo au format JPG, PNG ou WebP.')
  }
  if (file.size > 5 * 1024 * 1024) throw new Error('La photo doit peser au maximum 5 Mo.')
  let image
  try {
    image = await createImageBitmap(file)
    const side = Math.min(image.width, image.height)
    const size = Math.min(side, 256)
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = size
    const context = canvas.getContext('2d')
    context.imageSmoothingQuality = 'high'
    context.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, size, size)
    return canvas.toDataURL('image/webp', 0.9)
  } catch {
    throw new Error('Impossible de lire cette photo. Choisissez un autre fichier.')
  } finally {
    image?.close()
  }
}
