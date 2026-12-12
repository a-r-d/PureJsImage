import { createImageLibrary } from 'purejsimage/browser'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { createHandler } from './handler.ts'
import { limits } from './previews.ts'

const images = createImageLibrary([jpegCodec])
const owner = '4a233223-26d0-4e18-b55a-78332c581254'
const photo = '8b439546-826e-44fb-85de-a65b08fe896f'
const folder = `${owner}/${photo}`
const key = 'sb_publishable_local'
const authorization = 'Bearer local-session'
const sample = await Deno.readFile('../../docs-astro/public/assets/readme/whole-slide-viewer.jpg')
const rotated = await Deno.readFile('../../docs-astro/public/fixtures/exif/orientation-6.jpg')

function equal(actual: unknown, expected: unknown) {
  if (actual !== expected) throw new Error(`Expected ${expected}, got ${actual}`)
}

const saved = new Map<string, Uint8Array<ArrayBuffer>>()

async function verify(name: string, width: number, height: number, length: number, hash: string) {
  const bytes = saved.get(`${folder}/${name}.jpg`)
  if (!bytes) throw new Error(`Missing ${name}`)
  equal(bytes.length, length)
  equal(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).toHex(), hash)
  const image = await images.open(bytes)
  const pixels = await image.toRaw({ format: 'rgba8' })
  equal(pixels.width, width)
  equal(pixels.height, height)
  equal(pixels.data.byteLength, width * height * 4)
}

Deno.test('create photo previews with local Auth and Storage', async (t) => {
  let original = sample
  let type = 'image/jpeg'
  let failure = ''
  let limitedPath = ''
  let reads = 0
  const server = Deno.serve({ hostname: '127.0.0.1', port: 0, onListen() {} }, async (request) => {
    const path = new URL(request.url).pathname
    if (
      request.headers.get('apikey') !== key ||
      request.headers.get('Authorization') !== authorization
    ) {
      return new Response(null, { status: 401 })
    }
    if (path === limitedPath) {
      const headers = new Headers()
      if (path !== '/auth/v1/user') headers.set('Retry-After', '30')
      return new Response('Private service details', { status: 429, headers })
    }
    if (path === '/auth/v1/user')
      return Response.json({ id: failure === 'auth' ? '../bad' : owner })
    if (
      path === `/storage/v1/object/authenticated/photos/${folder}/original.jpg` &&
      request.method === 'GET'
    ) {
      reads++
      if (failure === 'read') return new Response(null, { status: 403 })
      return new Response(original, { headers: { 'Content-Type': type } })
    }

    const prefix = '/storage/v1/object/photos/'
    const name = path.slice(prefix.length)
    if (
      !path.startsWith(prefix) ||
      request.method !== 'POST' ||
      ![`${folder}/thumb.jpg`, `${folder}/web.jpg`].includes(name) ||
      request.headers.get('Content-Type') !== 'image/jpeg' ||
      request.headers.get('x-upsert') !== 'true'
    ) {
      return new Response(null, { status: 403 })
    }
    const bytes = new Uint8Array(await request.arrayBuffer())
    if (failure === 'web' && name.endsWith('/web.jpg')) return new Response(null, { status: 503 })
    if (failure === 'receipt') return Response.json({ Key: 'wrong-key' })
    saved.set(name, bytes)
    return Response.json({ Key: `photos/${name}` })
  })

  try {
    const handle = createHandler(`http://127.0.0.1:${server.addr.port}`, key)
    const run = (id = photo, token = authorization) =>
      handle(
        new Request(`http://localhost/previews?photo=${encodeURIComponent(id)}`, {
          method: 'POST',
          headers: { Authorization: token },
        }),
      )
    await t.step('reject bad sessions, paths and blocked reads before encoding', async () => {
      equal((await run(photo, '')).status, 401)
      equal((await run(photo, 'Bearer expired')).status, 401)
      equal((await run('../other/original.jpg')).status, 400)
      equal((await run(`${folder}/thumb.jpg`)).status, 400)
      failure = 'auth'
      equal((await run()).status, 401)
      equal(reads, 0)
      failure = 'read'
      equal((await run()).status, 404)
      equal(saved.size, 0)
      failure = ''
    })

    await t.step('report rate limits from Auth, download and either upload', async () => {
      for (const path of [
        '/auth/v1/user',
        `/storage/v1/object/authenticated/photos/${folder}/original.jpg`,
        `/storage/v1/object/photos/${folder}/thumb.jpg`,
        `/storage/v1/object/photos/${folder}/web.jpg`,
      ]) {
        limitedPath = path
        const response = await run()
        equal(response.status, 429)
        equal(response.headers.get('Retry-After'), path === '/auth/v1/user' ? null : '30')
        equal(await response.text(), 'Too many requests')
        equal(saved.size, path.endsWith('/web.jpg') ? 1 : 0)
      }
      limitedPath = ''
      saved.clear()
    })

    await t.step('reject wrong type, malformed input, excess bytes and excess pixels', async () => {
      type = 'image/png'
      equal((await run()).status, 415)
      type = 'image/jpeg'
      original = sample.subarray(0, 50)
      equal((await run()).status, 422)
      original = new Uint8Array(limits.maxInputBytes + 1)
      equal((await run()).status, 413)
      original = (
        await images
          .fromRaw(new Uint8Array(2001 * 2000), {
            width: 2001,
            height: 2000,
            format: 'gray8',
          })
          .jpeg()
          .toUint8Array()
      ).slice()
      equal(original.length < limits.maxInputBytes, true)
      equal((await run()).status, 413)
      equal(saved.size, 0)
    })

    await t.step(
      'fail closed on a wrong receipt or a failed second upload, then retry',
      async () => {
        original = sample
        failure = 'receipt'
        equal((await run()).status, 502)
        failure = 'web'
        equal((await run()).status, 502)
        equal(saved.size, 1)
        failure = ''
        const response = await run()
        equal(response.status, 200)
        equal(
          await response.text(),
          JSON.stringify({ paths: [`${folder}/thumb.jpg`, `${folder}/web.jpg`] }),
        )
        equal(saved.size, 2)
        await verify(
          'thumb',
          256,
          158,
          11895,
          '7dfa185599199581ac7008ceba7d771a0e8a7b00721737d1dd838174b53b62cb',
        )
        await verify(
          'web',
          1280,
          790,
          223303,
          '09f3348e6a717076e6a6dad6782fd5257d04e5bab32ef8589f82074e8fe5aa40',
        )
      },
    )

    await t.step('orient the small JPEG and skip the web copy', async () => {
      saved.clear()
      original = rotated
      const response = await run()
      equal(response.status, 200)
      equal(saved.size, 1)
      await verify(
        'thumb',
        256,
        171,
        6783,
        '1218f5327645988a544e08b00b43e565bb6c344019bb8e3812f83d19f7774b36',
      )
    })
  } finally {
    await server.shutdown()
  }
})
