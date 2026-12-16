import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { jpegService } from '@purejsimage/astro'
import { createImageLibrary, Uint8ArraySink } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { writeJpegMetadata } from 'purejsimage/jpeg-metadata'

const images = createImageLibrary([jpegCodec])
const photo = { src: '/_astro/photo.hash.jpg', width: 512, height: 728, format: 'jpg' }
const config = { endpoint: { route: '/_image' } }
const request = { src: photo, width: 160, height: 227 }

test('only accepts local JPEG variants and includes encoder settings in the URL', () => {
  const options = { images: [photo] }
  const service = jpegService(options)
  const href = service.getURL(request, config)
  const url = new URL(href, 'https://example.org')
  const target = service.parseURL(url)
  assert.deepEqual(target, { src: photo.src, width: 160, height: 227, format: 'jpeg', quality: 80 })
  assert.equal(url.searchParams.get('v'), '2')
  for (const change of [{ quality: 75 }, { cacheVersion: '1' }]) {
    const changed = jpegService({ ...options, ...change })
    assert.notEqual(changed.getURL(request, config), href)
    assert.equal(changed.parseURL(url), undefined)
  }
  const next = { ...photo, src: '/_astro/photo.other.jpg' }
  const changed = jpegService({ images: [next] })
  assert.notEqual(changed.getURL({ ...request, src: next }, config), href)
  assert.equal(changed.parseURL(url), undefined)
  for (const invalid of [
    { src: next },
    { src: photo.src },
    { height: 228 },
    { width: 159 },
    { format: 'png' },
    { quality: 50 },
    { widths: [160, 320] },
    { fit: 'cover' },
    { densities: [1, 2] },
  ])
    assert.throws(() => service.getURL({ ...request, ...invalid }, config))
  assert.throws(() => service.getRemoteSize())
  for (const src of [
    '/outside.jpg',
    '/_astro/../file.jpg',
    'https://example.org/photo.jpg',
    '/_astro/file.jpg?extra',
  ]) {
    assert.throws(() => jpegService({ images: [{ ...photo, src }] }))
  }
  for (const invalid of [
    { images: [] },
    { images: [{ ...photo, format: 'png' }] },
    { widths: [] },
    { widths: [0] },
    { quality: 101 },
    { cacheVersion: '' },
    { maxPixels: 10 },
    { maxInputBytes: -1 },
  ])
    assert.throws(() => jpegService({ ...options, ...invalid }))
  assert.throws(() => jpegService({ ...options, maxHeight: 226 }).getURL(request, config))
  assert.throws(() =>
    jpegService({ ...options, widths: [1024] }).getURL(
      { ...request, width: 1024, height: 1456 },
      config,
    ),
  )
})

async function rotatedJpeg() {
  const width = photo.height
  const height = photo.width
  const data = new Uint8Array(width * height * 3)
  for (let y = 0; y < 120; y++) for (let x = 0; x < 160; x++) data[(y * width + x) * 3] = 255
  const jpeg = await images.fromRaw(data, { width, height, format: 'rgb8' }).jpeg().toUint8Array()
  const sink = new Uint8ArraySink()
  await writeJpegMetadata(jpeg, sink, { exif: { orientation: 6 } })
  return sink.toUint8Array()
}

test('checks the loaded JPEG and the variant again before encoding', async () => {
  const data = await rotatedJpeg()
  const options = { images: [photo] }
  const service = jpegService(options)
  const target = service.parseURL(new URL(service.getURL(request, config), 'https://example.org'))
  assert.ok(target)
  await assert.rejects(service.transform(data, { ...target, width: 161 }), /Unknown JPEG/)
  await assert.rejects(service.transform(data, { ...target, quality: 95 }), /Unknown JPEG/)
  await assert.rejects(
    jpegService({ ...options, maxInputBytes: data.length - 1 }).transform(data, target),
    { code: 'LIMIT_EXCEEDED' },
  )
  const tiny = jpegService({
    images: [{ ...photo, width: 160, height: 227 }],
    maxPixels: 160 * 227,
  })
  await assert.rejects(tiny.transform(data, target), { code: 'LIMIT_EXCEEDED' })
})

async function checkPage(origin: string, path: string, width: number, height: number) {
  const page = await fetch(origin + path)
  const html = await page.text()
  assert.equal(page.status, 200, html)
  const src = html.match(/<img [^>]*src="([^"]+)"/)?.[1]
  assert.ok(src)
  assert.ok(html.includes(`width="${width}"`) && html.includes(`height="${height}"`))
  const url = new URL(src.replaceAll('&amp;', '&'), origin)
  assert.equal(url.origin, origin)
  const response = await fetch(url)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'image/jpeg')
  const result = await images.open(await response.arrayBuffer())
  const raw = await result.toRaw({ format: 'rgba8' })
  assert.deepEqual([raw.width, raw.height], [width, height])
  assert.equal((await result.metadata()).orientation, undefined)
  if (path === '/') {
    // Orientation 6 moves the red patch from the top left to the top right.
    assert.ok((raw.data[(10 * width + width - 10) * 4] ?? 0) > 180)
    assert.match(response.headers.get('cache-control') ?? '', /max-age=31536000/)
  }
  return url
}

test('Astro builds with Sharp and serves two imports on Node without native addons', async (t) => {
  const cwd = await mkdtemp(join(process.cwd(), '.astro-check-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  await mkdir(join(cwd, 'src/pages'), { recursive: true })
  const write = (path: string, content: string | Uint8Array) => writeFile(join(cwd, path), content)
  const second = await images
    .create({ width: 640, height: 427, background: '#328876' })
    .jpeg()
    .toUint8Array()
  await write('src/photo.jpg', await rotatedJpeg())
  await write('src/second.jpeg', second)
  await write(
    'astro.config.ts',
    `
    import node from '@astrojs/node'
    import { defineConfig } from 'astro/config'
    export default defineConfig({
      output: 'server',
      adapter: node({ mode: 'standalone' }),
      image: { service: {
        build: { entrypoint: 'astro/assets/services/sharp' },
        runtime: { entrypoint: './src/jpeg-service.ts' },
      } },
    })
  `,
  )
  await write(
    'src/jpeg-service.ts',
    `
    import { jpegService } from '@purejsimage/astro'
    import photo from './photo.jpg'
    import second from './second.jpeg'
    export default jpegService({ images: [photo, second] })
  `,
  )
  for (const [page, src, width] of [
    ['index', 'photo.jpg', 160],
    ['second', 'second.jpeg', 320],
    ['static', 'photo.jpg', 240],
  ] as const) {
    await write(
      `src/pages/${page}.astro`,
      `---
import { getImage } from 'astro:assets'
import photo from '../${src}'
export const prerender = ${page === 'static'}
const image = await getImage({ src: photo, width: ${width}, format: 'jpeg' })
---
<img src={image.src} {...image.attributes} alt="Test photo" />`,
    )
  }

  const cli = new URL('bin/astro.mjs', import.meta.resolve('astro/package.json'))
  execFileSync(process.execPath, [fileURLToPath(cli), 'build'], {
    cwd,
    env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1' },
  })
  const server = spawn(process.execPath, ['--no-addons', 'dist/server/entry.mjs'], {
    cwd,
    timeout: 30_000,
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0', ASTRO_NODE_LOGGING: 'enabled' },
  })
  const closed = once(server, 'close')
  let output = ''
  try {
    server.stderr.on('data', (chunk: Buffer) => {
      output += chunk.toString()
    })
    for await (const line of createInterface({ input: server.stdout })) {
      output += line
      const origin = line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
      if (!origin) continue
      const first = await checkPage(origin, '/', 160, 227)
      const secondUrl = await checkPage(origin, '/second/', 320, 213)
      const built = await checkPage(origin, '/static/', 240, 341)
      assert.match(built.pathname, /^\/_astro\//)
      assert.equal(first.pathname, '/_image')
      assert.equal(first.searchParams.get('q'), '80')
      assert.equal(secondUrl.pathname, '/_image')
      assert.notEqual(secondUrl.searchParams.get('href'), first.searchParams.get('href'))
      for (const [key, value] of [
        ['href', 'https://example.org/photo.jpg'],
        ['href', '/_astro/other.jpg'],
        ['w', '160px'],
        ['w', '0160'],
        ['w', '321'],
        ['h', '228'],
        ['v', 'old'],
        ['q', '90'],
        ['format', 'png'],
      ] as const) {
        const altered = new URL(first)
        altered.searchParams.set(key, value)
        assert.equal((await fetch(altered)).status, 400, altered.href)
      }
      assert.equal((await fetch(`${first.href}&w=160`)).status, 400)
      const href = first.searchParams.get('href')
      assert.ok(href && /^\/_astro\/photo\.[\w-]+\.jpg$/.test(href))
      const file = join(cwd, 'dist/client', href)
      await writeFile(file, second)
      assert.equal((await fetch(first)).status, 500)
      await truncate(file, 12_000_001)
      assert.equal((await fetch(first)).status, 500)
      return
    }
    assert.fail('Server closed before listening')
  } catch (error) {
    throw new Error(`Astro server failed: ${output}`, { cause: error })
  } finally {
    server.kill()
    await closed
  }
})
