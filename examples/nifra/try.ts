import { writeFile } from 'node:fs/promises'
import { server } from '@nifrajs/core/server'
import { selfHostedLoader } from '@nifrajs/image'
import { createPhotoHandler } from './handler.ts'

const photos = createPhotoHandler('./photos')
const app = server().get('/_image', (c) => photos(c.req))
const load = selfHostedLoader({ endpoint: '/_image' })
const path = load({ src: '/orientation-6.jpg', width: 192, quality: 75 })
const url = new URL(path, 'http://localhost')

const headers = new Headers({ Accept: 'image/webp' })
const first = await app.fetch(new Request(url, { headers }))
const tag = first.headers.get('etag')
if (!first.ok || !tag || first.headers.get('content-type') !== 'image/webp') {
  throw new Error(`Unexpected image response ${first.status}`)
}
await writeFile('thumb.webp', await first.bytes(), { flag: 'wx' })

headers.set('If-None-Match', tag)
const second = await app.fetch(new Request(url, { headers }))
if (second.status !== 304) throw new Error('Expected HTTP 304 on revalidation')
console.log(first.status, second.status)
