import { expect, it } from 'vitest'
import { Image } from './image-library.ts'

// The crop ends at the last byte and spans two decoder blocks. Each block
// has a gap between rows, but no padding after its final pixel.
const data = Uint8Array.from({ length: 3 * 17 * 4 }, (_, i) => (i * 53) & 255)
const cropped = Image.fromRaw(data, { width: 3, height: 17, format: 'rgba8' }).crop({
  x: 1,
  y: 0,
  width: 2,
  height: 17,
})
const packed = data.filter((_, i) => i % 12 >= 4)

it.each([
  ['BMP', cropped.bmp({ alpha: true })],
  ['PAM', cropped.pam()],
  ['QOI', cropped.qoi({ channels: 4 })],
  ['TGA', cropped.tga({ alpha: true, rle: true })],
] as const)('round-trips a raw crop through %s without row padding', async (_, output) => {
  const decoded = await Image.open(await output.toUint8Array())
  const pixels = await decoded.toRaw()
  expect(pixels).toMatchObject({ width: 2, height: 17, format: 'rgba8' })
  expect(pixels.data).toEqual(packed)
})

it('encodes the same Radiance HDR bytes from cropped and packed rows', async () => {
  const compact = Image.fromRaw(packed, { width: 2, height: 17, format: 'rgba8' })
  expect(await cropped.hdr().toUint8Array()).toEqual(await compact.hdr().toUint8Array())
})
