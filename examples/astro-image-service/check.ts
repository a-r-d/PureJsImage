import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { cp, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

async function checkPage(origin: string, path: string, width: number, height: number) {
  const page = await fetch(origin + path)
  assert.equal(page.status, 200)
  const html = await page.text()
  const src = html.match(/<img [^>]*src="([^"]+)"/)?.[1]
  assert.ok(src)
  const url = new URL(src.replaceAll('&amp;', '&'), origin)
  assert.equal(url.origin, origin)
  const response = await fetch(url)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'image/jpeg')
  const bytes = new Uint8Array(await response.arrayBuffer())
  const { data, info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true })
  assert.deepEqual([info.width, info.height], [width, height])
  assert.ok(html.includes(`width="${width}"`) && html.includes(`height="${height}"`))
  assert.equal((await sharp(bytes).metadata()).orientation, undefined)
  // The red corner moves from top left to top right after EXIF orientation 6.
  const pixel = (10 * width + width - 10) * info.channels
  assert.ok(data.readUInt8(pixel) > 180 && data.readUInt8(pixel + 2) < 60)
  return url
}

// Astro rounds width / aspectRatio. The last three fixtures hit half-pixel boundaries.
for (const { width, height, largeHeight, smallHeight, staticHeight } of [
  { width: 480, height: 720, largeHeight: 480, smallHeight: 240, staticHeight: 360 },
  { width: 640, height: 427, largeHeight: 213, smallHeight: 107, staticHeight: 160 },
  { width: 1024, height: 728, largeHeight: 227, smallHeight: 114, staticHeight: 171 },
  { width: 512, height: 728, largeHeight: 455, smallHeight: 227, staticHeight: 341 },
]) {
  test(`serves a ${width} × ${height} oriented JPEG without native addons`, async (t) => {
    // Keep the test inside the example so the build can resolve its dev dependencies.
    const cwd = await mkdtemp(join(process.cwd(), '.astro-check-'))
    t.after(() => rm(cwd, { recursive: true, force: true }))
    await cp('astro.config.ts', join(cwd, 'astro.config.ts'))
    await cp('src', join(cwd, 'src'), { recursive: true })
    const create = { width: height, height: width, channels: 3, background: '#1234cc' } as const
    const photo = await sharp({ create })
      .composite([
        {
          input: { create: { ...create, width: 180, height: 120, background: '#dd2211' } },
          left: 0,
          top: 0,
        },
      ])
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer()
    await writeFile(join(cwd, 'src/photo.jpg'), photo)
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
    try {
      let output = ''
      server.stderr.on('data', (chunk: Buffer) => {
        output += chunk.toString()
      })
      for await (const line of createInterface({ input: server.stdout })) {
        output += line
        const origin = line.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
        if (!origin) continue
        const staticImage = await checkPage(origin, '/static/', 240, staticHeight)
        assert.match(staticImage.pathname, /^\/_astro\//)
        const large = await checkPage(origin, '/', 320, largeHeight)
        const small = await checkPage(origin, '/?size=small', 160, smallHeight)
        assert.equal(large.pathname, '/_image')
        assert.equal(small.pathname, '/_image')
        assert.notEqual(small.href, large.href)
        for (const [name, value] of [
          ['href', 'https://example.org/photo.jpg'],
          ['href', '/other.jpg'],
          ['w', '321'],
          ['w', '320px'],
          ['v', '0'],
          ['v', '1'],
          ['format', 'png'],
          ['quality', '100'],
        ] as const) {
          const invalid = new URL(large)
          invalid.searchParams.set(name, value)
          assert.equal((await fetch(invalid)).status, 400, invalid.href)
        }
        assert.equal((await fetch(`${large.href}&w=320`)).status, 400)

        // Change only the temporary build's file to exercise the actual endpoint errors.
        const href = large.searchParams.get('href')
        assert.ok(href && /^\/_astro\/photo\.[\w-]+\.jpg$/.test(href))
        const original = join(cwd, 'dist/client', href)
        await writeFile(original, await sharp(photo).resize(100).jpeg().toBuffer())
        assert.equal((await fetch(large)).status, 500)
        assert.match(output, /Unexpected JPEG size/)
        const sof = photo.indexOf(Buffer.from([0xff, 0xc0]))
        assert.ok(sof > 0)
        photo.writeUInt16BE(5000, sof + 5)
        photo.writeUInt16BE(5000, sof + 7)
        await writeFile(original, photo)
        assert.equal((await fetch(large)).status, 500)
        assert.match(output, /pixel/i)
        await truncate(original, 12_000_001)
        assert.equal((await fetch(large)).status, 500)
        assert.match(output, /input.*bytes/i)
        await writeFile(original, 'broken')
        assert.equal((await fetch(large)).status, 500)
        await rm(original)
        assert.equal((await fetch(large)).status, 404)
        return
      }
      assert.fail(output)
    } finally {
      server.kill()
      await closed
    }
  })
}
