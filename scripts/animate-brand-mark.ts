// Run with node scripts/animate-brand-mark.ts from the repository root.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { encodeGifAnimation } from '../src/codec-entries/gif.ts'
import { pngCodec } from '../src/codec-entries/png.ts'
import { encodeWebpAnimation } from '../src/codec-entries/webp.ts'
import { createImageLibrary } from '../src/index.ts'
import { encodePngAnimation } from '../src/node-apng.ts'
import { rasterizeSvg } from '../src/svg/index.ts'
import { brandFrame } from './brand-motion.ts'

const assets = 'docs-astro/public/assets'
const output = `${assets}/brand/animated`
const source = (await readFile(`${assets}/readme/brand-mark.svg`, 'utf8')).replace(
  ' role="img"',
  '',
)

// Hold the poster frame for the quiet beat. Rasterize on demand so we don't
// keep a full sequence of 512px canvases in memory while encoding.
const motionMs = 2520
function* frames(size: number, stepMs: number, artwork: string) {
  for (let ms = 0; ms <= motionMs; ms += stepMs) {
    const { data } = rasterizeSvg(brandFrame(artwork, ms), { width: size })
    yield { data, durationMs: ms === 0 ? 680 : stepMs }
  }
}

// The square icon occupies the full height at the left of each README logo.
// Reuse the original canvas and replace only that square between frames.
function* logoFrames(data: Uint8Array, width: number, height: number) {
  const rowBytes = height * 4
  for (const icon of frames(height, 40, source)) {
    for (let y = 0; y < height; y++) {
      data.set(icon.data.subarray(y * rowBytes, (y + 1) * rowBytes), y * width * 4)
    }
    yield { data, durationMs: icon.durationMs }
  }
}

const images = createImageLibrary([pngCodec])
for (const theme of ['light', 'dark']) {
  const name = `purejsimage-accent-for-${theme}-1024`
  const logo = await images.open(await readFile(`${assets}/brand/${name}.png`))
  const pixels = await logo.toRaw({ format: 'rgba8' })
  if (pixels.format !== 'rgba8') throw new Error('Expected an RGBA8 logo')
  const { data, width, height } = pixels
  await writeFile(
    `${assets}/readme/${name}.gif`,
    encodeGifAnimation(logoFrames(data, width, height), { width, height, loop: 0, dither: 0 }),
  )
}

await mkdir(output, { recursive: true })
// The homepage uses just the columns, without the app icon's dark square.
const field = source.replace(/<rect [^>]+\/>/, '')
for (const [name, artwork] of [
  ['brand-mark', source],
  ['height-field', field],
] as const) {
  for (const size of [128, 512]) {
    const stepMs = name === 'brand-mark' && size === 512 ? 20 : 40
    const options = { width: size, height: size, loop: 0 }
    const base = `${output}/purejsimage-${name}-${size}`
    await writeFile(
      `${base}.png`,
      encodePngAnimation(frames(size, stepMs, artwork), {
        ...options,
        frameCount: 1 + motionMs / stepMs,
      }),
    )
    await writeFile(
      `${base}.gif`,
      encodeGifAnimation(frames(size, stepMs, artwork), { ...options, dither: 0 }),
    )
    await writeFile(
      `${base}.webp`,
      encodeWebpAnimation(frames(size, stepMs, artwork), { ...options, lossless: true, effort: 4 }),
    )
  }
}
