import { readFile } from 'node:fs/promises'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { preparePhoto } from '../examples/react-upload/photo.ts'

it('returns a resized JPEG File under the selected limit for the React guide sample', async () => {
  const data = await readFile('docs-astro/public/assets/readme/whole-slide-viewer.jpg')
  const source = new File([data], 'original.jpg', { type: 'image/jpeg' })
  const photo = await preparePhoto(source, 100_000)
  expect(photo).toBeInstanceOf(File)
  expect(photo.name).toBe('photo.jpg')
  expect(photo.type).toBe('image/jpeg')
  expect(photo.size).toBeLessThanOrEqual(100_000)
  const { info } = await sharp(await photo.arrayBuffer())
    .raw()
    .toBuffer({ resolveWithObject: true })
  expect(info).toMatchObject({ width: 640, height: 395 })
})

it('turns phone images upright without enlarging them or keeping the EXIF tag', async () => {
  const input = await sharp({ create: { width: 40, height: 20, channels: 3, background: 'red' } })
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer()
  const file = new File([Uint8Array.from(input)], 'phone.jpg')
  const photo = await preparePhoto(file, 500_000)
  const metadata = await sharp(await photo.arrayBuffer()).metadata()
  expect(metadata).toMatchObject({ width: 20, height: 40 })
  expect(metadata.orientation).toBeUndefined()
  await expect(preparePhoto(file, 1)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
})

it('rejects invalid JPEG bytes even when the input advertises image/jpeg', async () => {
  const input = new File(['invalid image'], 'photo.jpg', { type: 'image/jpeg' })
  await expect(preparePhoto(input, 100_000)).rejects.toMatchObject({ code: 'UNSUPPORTED_FORMAT' })
})

it('applies mirrored phone orientation tags and leaves no orientation tag', async () => {
  for (const name of ['orientation-5.jpg', 'orientation-7.jpg']) {
    const bytes = await readFile(`docs-astro/public/fixtures/exif/${name}`)
    const file = new File([bytes], name, { type: 'image/jpeg' })
    const photo = await preparePhoto(file, 500_000)
    expect(photo.type).toBe('image/jpeg')
    const metadata = await sharp(await photo.arrayBuffer()).metadata()
    expect(metadata).toMatchObject({ format: 'jpeg', width: 384, height: 256 })
    expect(metadata.orientation).toBeUndefined()
    const { data, info } = await sharp(await photo.arrayBuffer())
      .raw()
      .toBuffer({ resolveWithObject: true })
    expect(info).toMatchObject({ width: 384, height: 256, channels: 3 })
    const offset = (52 * info.width + 56) * info.channels
    for (const [channel, expected] of [
      [0, 255],
      [1, 202],
      [2, 88],
    ] as const) {
      expect(Math.abs(data.readUInt8(offset + channel) - expected)).toBeLessThanOrEqual(24)
    }
  }
})
