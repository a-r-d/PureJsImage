import { Pica } from 'pica'

const resizer = new Pica()
export async function thumbnail(input: ArrayBuffer) {
  const bitmap = await createImageBitmap(new Blob([input], { type: 'image/jpeg' }))
  try {
    const canvas = document.createElement('canvas')
    canvas.width = 800
    canvas.height = 600
    await resizer.resize(bitmap, canvas, { filter: 'lanczos3' })
    return new Uint8Array(await (await resizer.toBlob(canvas, 'image/jpeg', 0.8)).arrayBuffer())
  } finally {
    bitmap.close()
  }
}
