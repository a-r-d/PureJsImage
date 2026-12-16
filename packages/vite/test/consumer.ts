import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type TestContext, test } from 'node:test'
import jpegBudget, { type JpegBudgetOptions } from '@purejsimage/vite'
import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { build, type Plugin } from 'vite'

const images = createImageLibrary([jpegCodec])
const pixels = new Uint8Array(640 * 480 * 3)
let seed = 42
for (let i = 0; i < pixels.length; i++) {
  seed = Math.imul(seed, 1664525) + 1013904223
  pixels[i] = seed >>> 24
}
const original = Buffer.from(
  await images
    .fromRaw(pixels, { width: 640, height: 480, format: 'rgb8' })
    .jpeg({ quality: 95 })
    .toBuffer(),
)

async function project(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'vite-jpeg-budget-'))
  t.after(() => rm(root, { force: true, recursive: true }))
  const write = (name: string, contents: string | Uint8Array) =>
    writeFile(join(root, name), contents)
  const read = (name: string) => readFile(join(root, 'dist', name))
  await write('photo.jpg', original)
  await write(
    'index.html',
    '<img src="./photo.jpg"><script type="module" src="./main.ts"></script>',
  )
  await write('main.ts', 'import photo from "./photo.jpg"; import "./app.css"; console.log(photo)')
  await write('app.css', 'body { background: url(./photo.jpg) }')
  const run = (plugins: Plugin[], write = true) =>
    build({
      configFile: false,
      root,
      logLevel: 'silent',
      base: '/shop/',
      plugins,
      build: { manifest: true, write },
    })
  return { root, read, write, run }
}

test('changes JPEG, CSS and JS URLs together and writes the advertised bytes', async (t) => {
  assert.ok(original.length > 150_000)
  const { root, read, run } = await project(t)
  async function compile(options?: JpegBudgetOptions) {
    await run([options ? jpegBudget(options) : jpegBudget()])
    const assets = await readdir(join(root, 'dist', 'assets'))
    const jpeg = assets.find((name) => name.endsWith('.jpg'))
    const js = assets.find((name) => name.endsWith('.js'))
    const css = assets.find((name) => name.endsWith('.css'))
    assert.ok(jpeg && js && css)
    const html = (await read('index.html')).toString()
    assert.ok(html.includes(`/shop/assets/${js}`))
    assert.ok(html.includes(`/shop/assets/${css}`))
    for (const file of ['index.html', `assets/${js}`, `assets/${css}`]) {
      assert.ok((await read(file)).toString().includes(`/shop/assets/${jpeg}`), file)
    }
    assert.ok((await read('.vite/manifest.json')).toString().includes(`assets/${jpeg}`))
    const bytes = await read(`assets/${jpeg}`)
    assert.ok(bytes.length <= (options?.maxBytes ?? 150_000))
    const { width, height } = await (await images.open(bytes)).toRaw()
    assert.deepEqual([width, height], [640, 480])
    return { jpeg, js, css, bytes }
  }
  const untouched = await compile({ maxBytes: original.length })
  assert.deepEqual(untouched.bytes, original)
  const defaults = await compile()
  assert.notEqual(defaults.jpeg, untouched.jpeg)
  // Old builds used this fingerprint for the default settings and 0.24 encoder.
  assert.doesNotMatch(defaults.jpeg, /baea1a6eae63-/)
  const tighter = await compile({ maxBytes: 120_000 })
  assert.notDeepEqual(defaults.bytes, tighter.bytes)
  assert.notEqual(defaults.jpeg, tighter.jpeg)
  assert.notEqual(defaults.js, tighter.js)
  assert.notEqual(defaults.css, tighter.css)
  assert.deepEqual(await compile({ maxBytes: 120_000 }), tighter)
  assert.deepEqual(await readFile(join(root, 'photo.jpg')), original)
})

test('fails on impossible limits, oversized inputs and invalid JPEG headers', async (t) => {
  const { run, write } = await project(t)
  assert.throws(() => jpegBudget({ maxBytes: 0 }), /maxBytes/)
  await assert.rejects(run([jpegBudget({ maxBytes: 1 })]), /photo.*maxBytes=1/)
  await assert.rejects(run([jpegBudget({ maxInputBytes: 1024 })]), /photo.*input/i)
  await assert.rejects(
    run([jpegBudget({ maxBytes: original.length, maxPixels: 10 })]),
    /photo.*pixel/i,
  )
  await write('photo.jpg', new Uint8Array(4096))
  await assert.rejects(run([jpegBudget()]), /photo.*\.jpg/)
})

test('respects custom names and varies hashed URLs with the quality ceiling', async (t) => {
  const { root, read, write } = await project(t)
  await write('index.html', '<img src="./photo.jpg">')
  async function render(maxQuality: number, pattern: string) {
    await build({
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: [jpegBudget({ maxQuality })],
      build: {
        rolldownOptions: { output: { assetFileNames: () => pattern } },
      },
    })
    const [name] = await readdir(join(root, 'dist', 'images'))
    assert.ok(name)
    assert.ok((await read('index.html')).toString().includes(`/images/${name}`))
    return { name, bytes: await read(`images/${name}`) }
  }
  const pattern = 'images/[name]-[hash:10][extname]'
  const first = await render(50, pattern)
  const second = await render(60, pattern)
  assert.notEqual(first.name, second.name)
  assert.notDeepEqual(first.bytes, second.bytes)
  const fixed = await render(60, 'images/[name][extname]')
  assert.equal(fixed.name, 'photo.jpg')
  assert.deepEqual(fixed.bytes, second.bytes)
})

test('handles early emitted JPEGs in memory and leaves other assets, inline URLs and public files alone', async (t) => {
  const { run, read, write, root } = await project(t)
  const extra: Plugin = {
    name: 'extra-assets',
    buildStart() {
      this.emitFile({ type: 'asset', fileName: 'cover.JPEG', source: original })
      this.emitFile({ type: 'asset', fileName: 'logo.svg', source: '<svg/>' })
    },
  }
  await write('index.html', '<img src="./photo.jpg?inline"><img src="/static.jpg">')
  await mkdir(join(root, 'public'))
  await write('public/static.jpg', original)
  const result = await run([jpegBudget(), extra], false)
  assert.ok(!Array.isArray(result) && 'output' in result)
  const cover = result.output.find((item) => item.fileName === 'cover.JPEG')
  assert.ok(cover?.type === 'asset' && cover.source.length <= 150_000)
  await run([jpegBudget(), extra])
  assert.ok((await read('cover.JPEG')).length <= 150_000)
  assert.equal((await read('logo.svg')).toString(), '<svg/>')
  assert.deepEqual(await read('static.jpg'), original)
  assert.ok((await read('index.html')).toString().includes(original.toString('base64')))
})

test('a later plugin cannot silently write an oversized JPEG', async (t) => {
  const { run } = await project(t)
  const late: Plugin = {
    name: 'late-replacement',
    enforce: 'post',
    generateBundle: {
      order: 'post',
      handler(_, bundle) {
        for (const item of Object.values(bundle)) {
          if (item.type === 'asset' && item.fileName.endsWith('.jpg')) item.source = original
        }
      },
    },
  }
  await assert.rejects(run([jpegBudget(), late]), /photo.*written JPEG exceeds maxBytes=150000/)
})
