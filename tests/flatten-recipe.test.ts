import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { flatten } from '../examples/recipes/flatten.ts'
import { jpegCodec } from '../src/codec-entries/jpeg.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { createImageLibrary } from '../src/index.ts'

it('blends a transparent PNG and its half-opaque edge onto white before JPEG encoding', async () => {
  const png = new PNG({ width: 48, height: 16 })
  const edge = [96, 48, 224, 128]
  const center = [96, 48, 224, 255]
  png.data.fill(0)
  for (let y = 0; y < png.height; y++) {
    for (let x = 16; x < png.width; x++) {
      png.data.set(x < 32 ? edge : center, (y * png.width + x) * 4)
    }
  }
  const input = PNG.sync.write(png)
  const directory = await mkdtemp(join(tmpdir(), 'png-to-jpeg-'))
  try {
    const path = join(directory, 'logo.png')
    await writeFile(path, input)
    const white = await flatten(path)
    const images = createImageLibrary([pngCodec, jpegCodec])
    const logo = await images.open(input)
    expect(await logo.jpeg({ quality: 90 }).toBuffer()).toEqual(white)
    expect(await logo.jpeg({ quality: 90, background: 'transparent' }).toBuffer()).toEqual(white)

    const discarded = await logo
      .convertPixelFormat({ format: 'rgb8', alphaRemoval: { mode: 'discard' } })
      .jpeg({ background: '#ffffff', quality: 90 })
      .toBuffer()
    const rgb = await sharp(white).raw().toBuffer({ resolveWithObject: true })
    expect(rgb.info).toMatchObject({ width: 48, height: 16, channels: 3 })
    const wrong = await sharp(discarded).raw().toBuffer()
    // Sample the middle of each stripe and allow for JPEG rounding.
    const expectRgb = (data: Uint8Array, x: number, expected: number[]) => {
      const offset = (8 * png.width + x) * 3
      for (const [channel, value] of expected.entries()) {
        expect(Math.abs((data[offset + channel] ?? -255) - value)).toBeLessThanOrEqual(2)
      }
    }
    expectRgb(wrong, 8, [0, 0, 0])
    expectRgb(wrong, 24, [96, 48, 224])
    expectRgb(rgb.data, 8, [255, 255, 255])
    expectRgb(rgb.data, 24, [175, 151, 239])
    expectRgb(rgb.data, 40, [96, 48, 224])

    const preserved = PNG.sync.read(Buffer.from(await logo.png().toBuffer()))
    expect(preserved.data).toEqual(png.data)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
