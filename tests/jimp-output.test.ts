import { expect, it } from 'vitest'
import { createImageLibrary } from '../src/index.ts'

const images = createImageLibrary([])

// Jimp #1421 lost the far edge of a ramp and returned black on single-row images.
it.each(['nearest', 'bilinear', 'bicubic', 'mitchell', 'lanczos2', 'lanczos3'] as const)(
  '%s enlarges a one-pixel strip equally in either direction and on either axis',
  async (kernel) => {
    const ramp = Uint8Array.of(10, 58, 106, 154, 202)
    const horizontal = { width: 5, height: 1, format: 'gray8' } as const
    const vertical = { width: 1, height: 5, format: 'gray8' } as const
    const across = { width: 10, height: 1, fit: 'fill', kernel } as const
    // Supply separate inputs so the planner cannot move the resize before a turn.
    const row = await images.fromRaw(ramp, horizontal).resize(across).toRaw()
    const mirrored = await images
      .fromRaw(ramp.slice().reverse(), horizontal)
      .resize(across)
      .flop()
      .toRaw()
    const column = await images
      .fromRaw(ramp, vertical)
      .resize({ ...across, width: 1, height: 10 })
      .toRaw()
    expect(row.data[0]).toBeLessThanOrEqual(10)
    expect(row.data[9]).toBeGreaterThanOrEqual(202)
    expect(mirrored.data).toEqual(row.data)
    expect(column.data).toEqual(row.data)
  },
)

it.each(['bilinear', 'lanczos3'] as const)(
  '%s keeps an opaque stripe centered between transparent pixels on either axis',
  async (kernel) => {
    const stripe = Uint8Array.of(255, 0, 0, 0, 255, 255, 255, 255, 0, 0, 255, 0)
    const size = { fit: 'fill', kernel } as const
    const row = images.fromRaw(stripe, { width: 3, height: 1, format: 'rgba8' })
    const column = images.fromRaw(stripe, { width: 1, height: 3, format: 'rgba8' })
    const across = await row
      .resize({ ...size, width: 6, height: 1 })
      .extractChannel('alpha')
      .toRaw()
    const down = await column
      .resize({ ...size, width: 1, height: 6 })
      .extractChannel('alpha')
      .toRaw()
    expect(across.data[2]).toBeGreaterThan(128)
    expect(across.data).toEqual(across.data.slice().reverse())
    expect(down.data).toEqual(across.data)
  },
)

it('rounds half-pixel heights consistently before cropping or padding', async () => {
  const pixels = Uint8Array.from({ length: 22 * 11 * 4 }, (_, i) => (i % 4 === 3 ? 255 : i))
  const image = images.fromRaw(pixels, { width: 22, height: 11, format: 'rgba8' })
  // 11 * (15 / 22) is just below 7.5 in binary floating point.
  const scaled = image.resize({ width: 15, height: 8, fit: 'fill' })
  const automatic = image.resize({ width: 15 })
  const cover = image.resize({ width: 15, height: 7, fit: 'cover', position: 'south' })
  const contain = image.resize({ width: 15, height: 9, fit: 'contain', position: 'south' })
  await expect(automatic.metadata()).resolves.toMatchObject({ width: 15, height: 8 })
  expect(await automatic.toRaw()).toEqual(await scaled.toRaw())
  expect(await cover.toRaw()).toEqual(
    await scaled.crop({ x: 0, y: 1, width: 15, height: 7 }).toRaw(),
  )
  expect(await contain.crop({ x: 0, y: 1, width: 15, height: 8 }).toRaw()).toEqual(
    await scaled.toRaw(),
  )
})

it('mirrors a non-square rotation without shifting it by half a pixel', async () => {
  const pixels = Uint8Array.from({ length: 7 * 6 }, (_, i) => i * 5)
  const image = images.fromRaw(pixels, { width: 7, height: 6, format: 'gray8' })
  // The rotated height is exactly 7 * 3/5 + 6 * 4/5 = 9 in both directions.
  const angle = (Math.atan2(3, 4) * 180) / Math.PI
  const forward = image.rotate(angle)
  const mirrored = image.flop().rotate(-angle).flop()
  const alpha = await forward.extractChannel('alpha').toRaw()
  expect(alpha).toMatchObject({ width: 10, height: 9 })
  expect(await mirrored.extractChannel('alpha').toRaw()).toEqual(alpha)
  // Compare visible colors without constraining RGB where alpha rounds to zero.
  expect(await mirrored.flatten().toRaw()).toEqual(await forward.flatten().toRaw())
})
