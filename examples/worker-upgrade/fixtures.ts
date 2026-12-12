import { readFile } from 'node:fs/promises'
import sharp from 'sharp'

const assets = '../../docs-astro/public'
export const sample = () => readFile(`${assets}/assets/readme/whole-slide-viewer.jpg`)
export const oriented = (tag: 6 | 7) => readFile(`${assets}/fixtures/exif/orientation-${tag}.jpg`)

export async function progressive() {
  return sharp(await sample())
    .resize(4000, 3000)
    .jpeg({ quality: 84, progressive: true })
    .toBuffer()
}
