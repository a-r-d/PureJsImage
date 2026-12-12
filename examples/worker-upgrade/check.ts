import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { build } from 'esbuild'
import { Miniflare } from 'miniflare'
import sharp from 'sharp'
import { limits, maxBytes } from './endpoint.ts'
import { oriented, progressive, sample } from './fixtures.ts'

const photo = await sample()
const large = await progressive()
const overPixels = await sharp({
  create: { width: 4001, height: 3000, channels: 3, background: 'navy' },
})
  .jpeg()
  .toBuffer()
const png = await sharp(photo).resize(128).png().toBuffer()

// A JPEG that cannot fit even at the quality floor.
const noise = new Uint8Array(960 * 640 * 3)
let seed = 17
for (let i = 0; i < noise.length; i++) {
  seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
  noise[i] = seed >>> 24
}
const busy = await sharp(noise, { raw: { width: 960, height: 640, channels: 3 } })
  .jpeg({ quality: 95 })
  .toBuffer()
assert(busy.byteLength < limits.maxInputBytes)

let upright: Buffer | undefined
for (const entry of ['legacy.ts', 'worker.ts']) {
  // Bundle each Worker separately so the new one never loads the old library.
  const { outputFiles } = await build({
    entryPoints: [entry],
    platform: 'browser',
    format: 'esm',
    bundle: true,
    write: false,
  })
  const bundle = outputFiles[0]
  assert(bundle)
  const mf = new Miniflare({
    cf: false,
    telemetry: { enabled: false },
    workers: [
      {
        config: {
          name: 'preview',
          compatibilityDate: '2026-12-08',
          manifest: {
            mainModule: 'worker.js',
            modules: { 'worker.js': { type: 'esm', contents: bundle.text } },
          },
        },
      },
    ],
  })
  const url = 'http://localhost/preview'
  const post = (body: Uint8Array, type = 'image/jpeg') =>
    mf.dispatchFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': type },
      body,
    })
  try {
    for (const [name, input, width, height] of [
      ['photo', photo, 960, 592],
      ['progressive', large, 960, 720],
      ['tag 6', await oriented(6), 384, 256],
      ['tag 7', await oriented(7), 384, 256],
    ] as const) {
      const response = await post(input)
      const small = name === 'tag 6' || name === 'tag 7'
      if (!small && entry === 'legacy.ts') {
        assert.equal(response.status, 413)
        assert.equal(await response.text(), 'Preview too large')
        console.log(entry, name, '413 Preview too large')
        continue
      }

      assert.equal(response.status, 200)
      assert.equal(response.headers.get('Content-Type'), 'image/jpeg')
      const bytes = Buffer.from(await response.arrayBuffer())
      assert(bytes.length <= maxBytes)
      const { data, info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true })
      assert.deepEqual([info.width, info.height], [width, height])
      const quality = Number(response.headers.get('X-Quality'))
      const attempts = Number(response.headers.get('X-Attempts'))
      if (small) {
        assert.equal(quality, 80)
        assert.equal(attempts, 1)
        // Yellow sun at the upper left, turquoise boat at the lower right.
        assert((data[(52 * width + 56) * 3] ?? 0) > 225)
        assert((data[(204 * width + 328) * 3] ?? 255) < 100)
        upright ??= bytes
        assert(upright.equals(bytes))
      } else {
        assert(quality >= 45 && quality < 80 && attempts > 1 && attempts <= 10)
      }
      console.log(entry, name, bytes.length, 'bytes, quality', quality, 'attempts', attempts)
      if (name === 'photo') {
        await mkdir('.output', { recursive: true })
        await writeFile('.output/preview.jpg', bytes)
      }
    }

    assert.equal((await mf.dispatchFetch(url)).status, 405)
    assert.equal((await post(Buffer.alloc(0))).status, 400)
    assert.equal((await post(photo, 'image/png')).status, 415)
    assert.equal((await post(png)).status, 415)
    assert.equal((await post(photo.subarray(0, 50))).status, 422)
    assert.equal((await post(Buffer.alloc(limits.maxInputBytes + 1))).status, 413)
    assert.equal((await post(overPixels)).status, 413)
    assert.equal((await post(busy)).status, 413)
  } finally {
    await mf.dispose()
  }
}
