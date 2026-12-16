import { expect, it } from 'vitest'
import { displace } from '../src/geometry.ts'
import { createImageLibrary } from '../src/index.ts'
import { pixelMask, rawOverlay } from '../src/rgba.ts'

it('reads overlapping overlays, masks and displacement maps like independent copies', async () => {
  const images = createImageLibrary([])
  const layout = { width: 2, height: 2, format: 'rgba8', stride: 8, alpha: 'straight' } as const
  // Writing the first destination pixel in place would replace the second source pixel.
  const original = Uint8Array.from([32, 64, 128, 192, 240].flatMap((v) => [v, v, v, 255]))
  const bytes = original.slice()
  const image = images.fromRaw(bytes.subarray(4), { ...layout, ownership: 'borrow' })
  const render = (data: Uint8Array<ArrayBuffer>) => {
    const pixels = { ...layout, data }
    return Promise.all([
      image.composite(rawOverlay(pixels)).toRaw(),
      image.composite(pixelMask(pixels, { channel: 'luminance' })).toRaw(),
      image
        .warp(displace(pixels, { x: 1, y: 1, interpolation: 'nearest', background: 'extend' }))
        .toRaw(),
    ])
  }
  const independent = await render(original.slice(0, 16))
  expect(await render(bytes.subarray(0, 16))).toEqual(independent)
  expect(bytes).toEqual(original)
})
