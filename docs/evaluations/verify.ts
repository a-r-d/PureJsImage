// Only run reviewed answers. Importing an answer executes it with this process's permissions.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import sharp from 'sharp'

const [task, response, consumer] = process.argv.slice(2)
assert(
  (task === 'thumbnail' || task === 'upload' || task === 'badge') && response && consumer,
  'Usage: node docs/evaluations/verify.ts thumbnail|upload|badge answer.md consumer-directory',
)

const root = resolve(consumer)
const pkg: unknown = JSON.parse(
  await readFile(join(root, 'node_modules/purejsimage/package.json'), 'utf8'),
)
assert(
  pkg && typeof pkg === 'object' && 'version' in pkg && pkg.version === '0.21.0',
  'Install 0.21.0 in the consumer directory',
)

const answer = (await readFile(response, 'utf8')).trim().replaceAll('\r\n', '\n')
const match = /^```js\n([\s\S]+?)\n```\s*\nSources: (\/\S*(?: +\/\S*)*)$/.exec(answer)
assert(match?.[1] && !match[1].includes('```'), 'Expected one js fence and Sources: /path/ ...')

// Resolve from the pinned installation, ignoring checkout aliases. Browser builds reject Node imports.
const bundle = await build({
  absWorkingDir: root,
  stdin: { contents: match[1], resolveDir: root, sourcefile: 'answer.mjs' },
  tsconfigRaw: '{}',
  platform: task === 'upload' ? 'browser' : 'node',
  format: 'esm',
  write: false,
  bundle: true,
  metafile: true,
  footer: { js: '//# sourceURL=answer.mjs' },
})
assert(
  Object.keys(bundle.metafile.inputs).some((path) => path.startsWith('node_modules/purejsimage/')),
  'Answer must use the installed purejsimage package',
)
const code = bundle.outputFiles[0]
assert(code)
const module: unknown = await import(
  `data:text/javascript;base64,${Buffer.from(code.contents).toString('base64')}`
)
assert(module && typeof module === 'object')
const fn: unknown = Object.getOwnPropertyDescriptor(module, task)?.value
assert(typeof fn === 'function', `Missing export ${task}`)

const run = async (bytes: Uint8Array) => {
  const input = Uint8Array.from(bytes)
  const output: unknown = await fn(
    task === 'upload' ? new File([input], 'photo.jpg', { type: 'image/jpeg' }) : input,
  )
  assert(output instanceof Uint8Array, 'Return a Uint8Array')
  if (task === 'upload') assert(output.length <= 100_000, 'Exceeded the upload limit')
  return output
}

async function decode(bytes: Uint8Array, format: string, width: number, height: number) {
  const image = sharp(bytes)
  assert.equal((await image.metadata()).format, format)
  const { data, info } = await image.ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  assert.deepEqual([info.width, info.height], [width, height], 'Unexpected output dimensions')
  return (x: number, y: number) => {
    const offset = (y * width + x) * 4
    return data.subarray(offset, offset + 4)
  }
}

const solid = (width: number, height: number, background: string) =>
  sharp({ create: { width, height, channels: 4, background } })

// The center square has a translucent red and opaque blue top row and a transparent lower half.
const badge = await solid(192, 96, 'transparent')
  .composite([
    {
      input: { create: { width: 48, height: 48, channels: 4, background: 'rgba(255,0,0,0.5)' } },
      left: 48,
      top: 0,
    },
    {
      input: { create: { width: 48, height: 48, channels: 4, background: 'blue' } },
      left: 96,
      top: 0,
    },
  ])
  .png()
  .toBuffer()

if (task === 'badge') {
  const pixel = await decode(await run(badge), 'png', 64, 64)
  assert.deepEqual([...pixel(8, 8)], [255, 0, 0, 128], 'Expected half-transparent red')
  assert.deepEqual([...pixel(56, 8)], [0, 0, 255, 255], 'Expected opaque blue')
  assert.equal(pixel(32, 56)[3], 0, 'Expected transparent background')
} else {
  const rotated = await sharp(badge)
    .flatten({ background: 'white' })
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer()
  const pixel = await decode(await run(rotated), 'jpeg', 96, 192)
  const color = pixel(72, 120)
  assert(color.readUInt8(2) > 220 && color.readUInt8(0) < 30, 'Expected blue after EXIF rotation')
  const photo = await readFile(
    new URL('../../docs-astro/public/assets/readme/whole-slide-viewer.jpg', import.meta.url),
  )
  if (task === 'thumbnail') {
    await decode(await run(photo), 'jpeg', 320, 197)
    await assert.rejects(
      run(Buffer.concat([photo], 12_000_001)),
      { code: 'LIMIT_EXCEEDED' },
      'Input byte limit',
    )
    const oversized = await solid(6000, 4001, 'white').jpeg().toBuffer()
    await assert.rejects(run(oversized), { code: 'LIMIT_EXCEEDED' }, 'Input pixel limit')
  } else {
    await decode(await run(photo), 'jpeg', 640, 395)
    const portrait = await solid(960, 1920, 'white').jpeg().toBuffer()
    await decode(await run(portrait), 'jpeg', 800, 1600)
    // A narrow, noisy JPEG cannot shrink further at the specified fallback width.
    const raw = Buffer.alloc(640 * 1000 * 3)
    let seed = 1
    for (let i = 0; i < raw.length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0
      raw[i] = seed >>> 24
    }
    const noisy = await sharp(raw, { raw: { width: 640, height: 1000, channels: 3 } })
      .jpeg({ quality: 95 })
      .toBuffer()
    await assert.rejects(run(noisy), { code: 'LIMIT_EXCEEDED' })
  }
}
console.log(`PASS ${task} | verify sources manually: ${match[2]}`)
