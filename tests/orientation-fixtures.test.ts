import { readFile } from 'node:fs/promises'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { makeThumbnail } from '../examples/recipes/orientation.ts'
import { openZipArchive } from '../src/archive/zip.ts'
import { MemorySource } from '../src/source.ts'

it('ships all eight tagged JPEGs with the same upright scene and license', async () => {
  const folder = 'docs-astro/public/fixtures/exif'
  const zip = await openZipArchive(
    new MemorySource(await readFile(`${folder}/exif-orientation.zip`)),
  )
  expect(zip.entries).toHaveLength(9)
  expect(Buffer.from(await zip.read('LICENSE')).equals(await readFile('LICENSE'))).toBe(true)
  for (let tag = 1; tag <= 8; tag++) {
    const name = `orientation-${tag}.jpg`
    const jpeg = await readFile(`${folder}/${name}`)
    expect(jpeg.equals(await zip.read(name))).toBe(true)
    expect(await sharp(jpeg).metadata()).toMatchObject({
      width: tag <= 4 ? 384 : 256,
      height: tag <= 4 ? 256 : 384,
      orientation: tag,
    })
    const thumbnail = await makeThumbnail(jpeg)
    expect((await sharp(thumbnail).metadata()).orientation).toBeUndefined()
    for (const decoder of [sharp(jpeg).autoOrient(), sharp(thumbnail)]) {
      const { data, info } = await decoder.raw().toBuffer({ resolveWithObject: true })
      expect(info).toMatchObject({ width: 384, height: 256, channels: 3 })
      for (const [x, y, r, g, b] of [
        [56, 52, 255, 202, 88],
        [328, 52, 255, 247, 233],
        [56, 204, 25, 62, 53],
        [328, 204, 72, 213, 207],
      ] as const) {
        const offset = (y * info.width + x) * info.channels
        for (const [channel, expected] of [r, g, b].entries()) {
          expect(Math.abs(data.readUInt8(offset + channel) - expected), name).toBeLessThanOrEqual(
            24,
          )
        }
      }
    }
  }
})
