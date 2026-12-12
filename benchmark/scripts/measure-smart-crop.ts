// Run from the repository root after npm run build.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import sharp from 'sharp'
import { jpegCodec } from '../../dist/codecs/jpeg.js'
import { createImageLibrary } from '../../dist/index.js'
import { smartCrop } from '../../dist/smart-crop.js'

// Manually labeled Earth, face, geyser plume and nearest enclosure in source pixels.
const photos = [
  [
    'earthrise-2400x2400',
    '24fd2a4f833534ca6741ed96d03b028ac1d8fda2cd129ded4d208535f541d4da',
    1182,
    1104,
    360,
    270,
  ],
  [
    'portrait-2400x3000',
    '2fe7a8ff672e9bbf5ffc63acc2f3c55946cf687e7a2db14d686b7494ad0c4679',
    825,
    680,
    960,
    1050,
  ],
  [
    'old-faithful-6000x4000',
    '6d1611a3d31daafe507ffd4f35abdf4376fa95bcb8c4a1bc496ad21e67844298',
    2025,
    1020,
    1500,
    1575,
  ],
  [
    'tundra-4000x3000',
    'af55711534d744a385a805d7c0ff20c7e32c19f9fb886b468b078af24ddb8ab6',
    1650,
    1900,
    920,
    660,
  ],
] as const
const images = createImageLibrary([jpegCodec])
sharp.concurrency(1)
sharp.cache(false)
for (const [name, hash, left, top, w, h] of photos) {
  const input = readFileSync(`benchmark/corpus/files/${name}.jpg`)
  if (createHash('sha256').update(input).digest('hex') !== hash)
    throw new Error('Unexpected fixture')
  const source = await sharp(input).metadata()
  for (const [width, height] of [
    [320, 320],
    [240, 400],
    [600, 200],
  ] as const) {
    const scale = Math.max(width / source.width, height / source.height)
    for (const position of ['center', 'attention', 'sharp-attention', 'sharp-entropy'] as const) {
      const run = async () => {
        let reads = 0,
          bytes = 0,
          planMs = 0
        const start = performance.now()
        let output: Uint8Array
        let region: { x: number; y: number; width: number; height: number }
        if (position === 'center' || position === 'attention') {
          const image = await images.open({
            size: input.length,
            async read(offset, length) {
              const data = input.subarray(offset, offset + length)
              bytes += data.length
              reads++
              return data
            },
          })
          const crop = await smartCrop(image, { width, height, position })
          planMs = performance.now() - start
          region = crop.region
          output = await crop.image.jpeg({ quality: 80 }).toBuffer()
        } else {
          const { data, info } = await sharp(input)
            .resize(width, height, {
              position:
                position === 'sharp-attention' ? sharp.strategy.attention : sharp.strategy.entropy,
            })
            .jpeg({ quality: 80 })
            .toBuffer({ resolveWithObject: true })
          output = data
          region = {
            x: Math.abs(info.cropOffsetLeft ?? 0) / scale,
            y: Math.abs(info.cropOffsetTop ?? 0) / scale,
            width: width / scale,
            height: height / scale,
          }
        }
        const ms = performance.now() - start
        const decoded = await sharp(output).raw().toBuffer({ resolveWithObject: true })
        if (
          decoded.info.width !== width ||
          decoded.info.height !== height ||
          region.x + region.width > source.width + 2 / scale ||
          region.y + region.height > source.height + 2 / scale
        )
          throw new Error('Invalid geometry')
        const dx = Math.max(
          0,
          Math.min(left + w, region.x + region.width) - Math.max(left, region.x),
        )
        const dy = Math.max(
          0,
          Math.min(top + h, region.y + region.height) - Math.max(top, region.y),
        )
        return {
          name,
          width,
          position,
          coverage: Math.round((100 * dx * dy) / (w * h)),
          ms,
          planMs,
          reads,
          sourceCopies: bytes / input.length,
        }
      }
      await run()
      const trials = [await run(), await run(), await run()]
      console.log(JSON.stringify(trials.sort((a, b) => a.ms - b.ms)[1]))
    }
  }
}
