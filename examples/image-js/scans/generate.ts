// Optional fixture regeneration from the repository root with its pinned Sharp dev dependency.
// Run: node examples/image-js/scans/generate.ts
import { join } from 'node:path'
import sharp from 'sharp'

const width = 64
const pageHeight = 48
const pixels = new Uint8Array(width * pageHeight * 2).fill(255)
function square(page: number, x: number, y: number, side: number) {
  for (let row = y; row < y + side; row++) {
    const start = ((page - 1) * pageHeight + row) * width + x
    pixels.fill(0, start, start + side)
  }
}
square(1, 4, 5, 6)
square(2, 4, 5, 6)
square(2, 32, 22, 10)

for (const compression of ['ccittfax4', 'packbits', 'lzw'] as const) {
  await sharp(pixels, { raw: { width, height: pageHeight * 2, pageHeight, channels: 1 } })
    .toColourspace('b-w')
    .tiff(compression === 'ccittfax4' ? { compression, bitdepth: 1 } : { compression })
    .toFile(join(import.meta.dirname, `${compression}.tif`))
}

await sharp(Uint8Array.of(255, 0, 0), { raw: { width: 1, height: 1, channels: 3 } })
  .tiff({ compression: 'lzw' })
  .toFile(join(import.meta.dirname, 'rgb.tif'))
