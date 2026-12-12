import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import sharp from 'sharp'
import webpack, { type Stats } from 'webpack'
import { config } from './build.ts'
import { jpegBudget } from './jpeg-budget.ts'

async function workspace(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'jpeg-budget-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

function build(context: string, maxBytes: number, entry = ['./photo.jpg']) {
  const options = config(maxBytes)
  return new Promise<Stats>((resolve, reject) => {
    webpack(
      {
        ...options,
        context,
        entry,
        output: { ...options.output, path: join(context, 'dist') },
        cache: { type: 'filesystem', cacheDirectory: join(context, 'cache') },
      },
      (error, stats) => {
        if (error || !stats) reject(error ?? new Error('Missing webpack stats'))
        else resolve(stats)
      },
    )
  })
}

test('the budget must be a positive whole number of bytes', () => {
  for (const value of [0, -1, 0.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => jpegBudget(value), /positive integer/)
  }
})

test('keeps small images intact and enforces a new cap on a warm webpack cache', async (t) => {
  const dir = await workspace(t)
  const create = { width: 120, height: 80, channels: 3, background: '#1234cc' } as const
  const photo = await sharp({ create })
    .composite([
      {
        input: { create: { ...create, width: 50, height: 40, background: '#dd2211' } },
        left: 0,
        top: 0,
      },
    ])
    .jpeg()
    .withMetadata({ orientation: 6 })
    .withExifMerge({ IFD0: { ImageDescription: 'test '.repeat(1000) } })
    .toBuffer()
  const png = await sharp({ create }).png().toBuffer()
  await writeFile(join(dir, 'photo.jpg'), photo)
  await writeFile(join(dir, 'cover.JPEG'), photo)
  await writeFile(join(dir, 'logo.png'), png)
  await writeFile(join(dir, 'app.ts'), 'console.log(20 + 22)')
  const entry = ['./app.ts', './photo.jpg', './cover.JPEG', './logo.png']
  const output = (name: string) => readFile(join(dir, 'dist', name))

  const first = await build(dir, photo.length, entry)
  assert.ok(!first.hasErrors(), first.toString())
  assert.deepEqual(await output('photo.jpg'), photo)

  const second = await build(dir, 3200, entry)
  assert.ok(!second.hasErrors(), second.toString())
  assert.equal(second.compilation.getAsset('main.js')?.info.minimized, true)
  assert.deepEqual(await output('logo.png'), png)
  const bytes = await output('photo.jpg')
  assert.ok(bytes.length <= 3200 && bytes.length < photo.length)
  assert.deepEqual(await output('cover.JPEG'), bytes)
  const decoded = sharp(bytes)
  const info = await decoded.metadata()
  assert.deepEqual([info.format, info.width, info.height], ['jpeg', 80, 120])
  assert.equal(info.exif, undefined)
  assert.ok(info.icc)
  assert.deepEqual(info.icc, (await sharp(photo).metadata()).icc)
  const pixel = await decoded.extract({ left: 70, top: 10, width: 1, height: 1 }).raw().toBuffer()
  assert.ok(pixel.readUInt8(0) > 180 && pixel.readUInt8(2) < 60)

  const failed = await build(dir, 1, entry)
  assert.ok(failed.hasErrors())
  assert.match(failed.toString(), /photo\.jpg from minimizer-webpack-plugin/)
  assert.match(failed.toString(), /No output fit maxBytes=1 /)
})

test('rejects a mislabeled asset and checks limits even below the output cap', async (t) => {
  const dir = await workspace(t)
  const path = join(dir, 'photo.jpg')
  const create = { width: 20, height: 10, channels: 3, background: '#1234cc' } as const
  await writeFile(path, await sharp({ create }).png().toBuffer())
  const mislabeled = await build(dir, 150_000)
  assert.ok(mislabeled.hasErrors())
  assert.match(mislabeled.toString(), /photo\.jpg/)

  const photo = await sharp({ create }).jpeg().toBuffer()
  const sof = photo.indexOf(Buffer.from([0xff, 0xc0]))
  assert.ok(sof > 0)
  photo.writeUInt16BE(5000, sof + 5)
  photo.writeUInt16BE(5000, sof + 7)
  await writeFile(path, photo)
  const oversized = await build(dir, 150_000)
  assert.ok(oversized.hasErrors())
  assert.match(oversized.toString(), /pixel/i)

  await truncate(path, 12_000_001)
  const large = await build(dir, 15_000_000)
  assert.ok(large.hasErrors())
  assert.match(large.toString(), /input.*bytes/i)
})
