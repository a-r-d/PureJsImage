import { createImageLibrary } from '../../src/browser.ts'
import { pngCodec } from '../../src/codec-entries/png.ts'

export const run = async () => {
  const images = createImageLibrary([pngCodec])
  const data = new ImageData(Uint8ClampedArray.of(42, 13, 81, 127, 9, 7, 2, 0), 2, 1)
  const fromData = images.fromImageData(data)
  data.data.fill(0)
  const exact = await fromData.toImageData()
  const png = await fromData.png().toBlob()
  const decoded = await (await images.open(png)).toImageData()

  const rgb = images.fromRaw(new Uint8Array(4 * 4 * 3).fill(255), {
    width: 4,
    height: 4,
    format: 'rgb8',
  })
  const opaque = await images.open(await rgb.png().toBlob())
  const rotated = await opaque.rotate(45).toImageData()

  const canvas = document.createElement('canvas')
  canvas.width = 4
  canvas.height = 2
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Missing 2D canvas')
  ctx.fillStyle = '#f00'
  ctx.fillRect(0, 0, 4, 2)
  const snapshot = images.fromCanvas(canvas)
  ctx.clearRect(0, 0, 4, 2)
  const small = await snapshot.resize({ width: 2 }).toImageData()
  ctx.putImageData(small, 0, 0)
  const read = await images.fromCanvas(canvas).crop({ x: 0, y: 0, width: 2, height: 1 }).toRaw()
  const gray = await images
    .fromRaw(Uint8Array.of(21, 255), { width: 2, height: 1, format: 'gray8' })
    .toImageData()
  let offscreen: number[] | undefined
  if (typeof OffscreenCanvas !== 'undefined') {
    const target = new OffscreenCanvas(2, 1)
    target.getContext('2d')?.putImageData(small, 0, 0)
    offscreen = Array.from((await images.fromCanvas(target).toImageData()).data)
  }
  let rejected = false
  try {
    images.fromCanvas(canvas, { limits: { maxInputBytes: 31 } })
  } catch (error) {
    rejected = error instanceof Error && 'code' in error && error.code === 'LIMIT_EXCEEDED'
  }
  return {
    cornerAlpha: rotated.data[3],
    exact: [...exact.data],
    decoded: [...decoded.data],
    small: [small.width, small.height],
    pixels: [...read.data],
    gray: [...gray.data],
    offscreen,
    rejected,
  }
}
