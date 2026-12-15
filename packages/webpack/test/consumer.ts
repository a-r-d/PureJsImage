import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import JpegBudgetPlugin, { type JpegBudgetOptions } from '@purejsimage/webpack'
import { createImageLibrary, Uint8ArraySink } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { writeJpegMetadata } from 'purejsimage/jpeg-metadata'
import webpack, { type Configuration, type Stats } from 'webpack'

const images = createImageLibrary([jpegCodec])
const width = 420
const height = 260
let seed = 1
const pixels = Uint8Array.from({ length: width * height * 3 }, () => {
  seed = (seed * 1664525 + 1013904223) >>> 0
  return seed >>> 24
})
const jpeg = await images
  .fromRaw(pixels, { width, height, format: 'rgb8' })
  .jpeg({ quality: 100 })
  .toUint8Array()
const sink = new Uint8ArraySink()
await writeJpegMetadata(jpeg, sink, { exif: { orientation: 6 } })
const photo = Buffer.from(sink.toUint8Array())

async function project(t: TestContext) {
  const context = await mkdtemp(join(tmpdir(), 'webpack-jpeg-'))
  t.after(() => rm(context, { recursive: true, force: true }))
  await writeFile(join(context, 'photo.JPEG'), photo)
  await writeFile(join(context, 'main.mjs'), 'import url from "./photo.JPEG?v=1"; console.log(url)')
  // webpack treats files written within its timestamp precision window as potentially dirty.
  for (const file of ['photo.JPEG', 'main.mjs'])
    await utimes(join(context, file), 1_700_000_000, 1_700_000_000)
  return context
}

function build(context: string, options?: JpegBudgetOptions, config: Configuration = {}) {
  return new Promise<Stats>((resolve, reject) => {
    webpack(
      {
        context,
        mode: 'production',
        entry: './main.mjs',
        cache: { type: 'filesystem', cacheDirectory: join(context, 'cache') },
        module: { rules: [{ test: /\.jpe?g$/i, type: 'asset/resource' }] },
        ...config,
        output: {
          path: join(context, 'dist'),
          assetModuleFilename: '[name].[contenthash:12][ext][query]',
          hashFunction: 'sha256',
          hashDigest: 'hex',
          ...config.output,
        },
        plugins: [new JpegBudgetPlugin(options), ...(config.plugins ?? [])],
      },
      (error, stats) => {
        if (error || !stats) reject(error ?? new Error('Missing webpack stats'))
        else resolve(stats)
      },
    )
  })
}

async function emittedPhoto(context: string, stats: Stats) {
  assert(!stats.hasErrors(), stats.toString())
  const asset = stats.compilation.getAssets().find(({ name }) => name.endsWith('.JPEG?v=1'))
  assert(asset)
  const filename = asset.name.split('?')[0]
  assert(filename)
  const bytes = await readFile(join(context, 'dist', filename))
  const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 12)
  assert.equal(filename, `photo.${hash}.JPEG`)
  const script = await readFile(join(context, 'dist/main.js'), 'utf8')
  assert(script.includes(asset.name), script)
  return bytes
}

test('the persistent cache respects new limits and keeps content hashes and URLs current', async (t) => {
  const context = await project(t)
  assert(photo.length > 150_000)
  const first = await build(context, { maxBytes: photo.length })
  assert.deepEqual(await emittedPhoto(context, first), photo)

  const defaults = await build(context)
  const bytes = await emittedPhoto(context, defaults)
  assert(bytes.length <= 150_000)
  const image = await images.open(bytes)
  const decoded = await image.toRaw()
  assert.deepEqual([decoded.width, decoded.height], [height, width])
  assert.equal((await image.metadata()).orientation, undefined)
  assert.equal(defaults.compilation.getAsset('main.js')?.info.minimized, true)
  const cached = defaults.toJson({ all: false, modules: true, cachedModules: true })
  assert(cached.modules?.some((module) => module.cached && module.name?.includes('photo.JPEG')))

  const lower = await emittedPhoto(context, await build(context, { maxQuality: 70 }))
  assert(lower.length < bytes.length)
  const failed = await build(context, { maxBytes: 1 })
  assert(failed.hasErrors())
  assert.match(failed.toString(), /photo\.JPEG/)
  assert.match(failed.toString(), /maxBytes=1/)
})

test('checks assets after other minimizers and leaves unrelated files alone', async (t) => {
  const context = await project(t)
  const stats = await build(
    context,
    {},
    {
      mode: 'development',
      devtool: false,
      plugins: [
        (compiler) => {
          const { Compilation, sources } = compiler.webpack
          compiler.hooks.thisCompilation.tap('EarlierPlugin', (compilation) => {
            compilation.hooks.processAssets.tap(
              { name: 'EarlierPlugin', stage: Compilation.PROCESS_ASSETS_STAGE_OPTIMIZE_SIZE },
              () => {
                compilation.emitAsset('copy.jpg', new sources.RawSource(photo), { minimized: true })
                compilation.emitAsset('other.txt?name=.jpg', new sources.RawSource('unchanged'))
              },
            )
          })
        },
      ],
    },
  )
  const data = await emittedPhoto(context, stats)
  assert(data.length <= 150_000)
  assert.deepEqual(await readFile(join(context, 'dist/copy.jpg')), data)
  assert.equal(await readFile(join(context, 'dist/other.txt'), 'utf8'), 'unchanged')
})

test('reports invalid input and limits even when the file is under budget', async (t) => {
  const context = await project(t)
  for (const options of [{ maxPixels: 10 }, { maxInputBytes: 12 }]) {
    const stats = await build(context, { maxBytes: photo.length, ...options })
    assert(stats.hasErrors())
    assert.match(stats.toString(), /photo\.JPEG/)
  }
  await writeFile(join(context, 'photo.JPEG'), 'invalid')
  const invalid = await build(context)
  assert(invalid.hasErrors())
  assert.match(invalid.toString(), /photo\.JPEG/)
})

test('rejects stale hashed names when webpack cannot update the URL', async (t) => {
  const context = await project(t)
  const disabled = await build(context, {}, { optimization: { realContentHash: false } })
  assert(disabled.hasErrors())
  assert.match(disabled.toString(), /realContentHash/)
  const short = await build(
    context,
    {},
    {
      output: { assetModuleFilename: '[name].[contenthash:4][ext]' },
    },
  )
  assert(short.hasErrors())
  assert.match(short.toString(), /six characters/)
})

test('preserves multi-picture JPEGs under budget and refuses to drop secondary images', async (t) => {
  const context = await project(t)
  const mpf = Buffer.concat([
    photo.subarray(0, 2),
    Buffer.from([255, 226, 0, 6, 77, 80, 70, 0]),
    photo.subarray(2),
  ])
  await writeFile(join(context, 'photo.JPEG'), mpf)
  const fits = await build(context, { maxBytes: mpf.length })
  assert.deepEqual(await emittedPhoto(context, fits), mpf)
  const oversized = await build(context)
  assert(oversized.hasErrors())
  assert.match(oversized.toString(), /multi-picture JPEG/)
})

test('invalid configuration fails immediately', () => {
  assert.throws(() => new JpegBudgetPlugin({ maxAttempts: 101 }), /maxAttempts/)
  assert.throws(() => new JpegBudgetPlugin({ maxPixels: 1.5 }), /maxPixels/)
  assert.throws(() => new JpegBudgetPlugin({ maxQuality: 101 }), /maxQuality/)
  assert.throws(() => new JpegBudgetPlugin({ maxBytes: 0 }))
  assert.throws(() => new JpegBudgetPlugin({ minQuality: 80, maxQuality: 50 }))
})
