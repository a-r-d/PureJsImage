import type { Request } from '@cloudflare/workers-types'
import { createImageLibrary, ImageError, type ImageSink } from 'purejsimage/browser'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { createPngCodec, pngCodec } from 'purejsimage/codecs/png'
import { explainImage } from 'purejsimage/evidence'
import { encodeWithBudget } from 'purejsimage/variants'

const photos = createImageLibrary([jpegCodec])
const png = createImageLibrary([pngCodec])
const recover = (maxExtraInflatedBytes: number) =>
  createImageLibrary([
    createPngCodec({ invalidPaletteIndex: 'opaque-black', maxExtraInflatedBytes }),
  ])
const recovery = recover(4)
const tight = recover(3)
const MiB = 1024 * 1024

async function thumbnail(input: ArrayBuffer, path: string) {
  const image = await photos.open(input, {
    limits: { maxInputBytes: 2 * MiB, maxPixels: 48_000_000 },
    tolerantDecoding: false,
  })
  const preview = image
    .autoOrient()
    .resize({
      width: 2000,
      height: 2000,
      fit: 'inside',
      withoutEnlargement: true,
      kernel: 'lanczos3',
    })
    .jpeg({ quality: 80, chromaSubsampling: '444', progressive: false })

  // The sink's own storage is separate from the JPEG working memory budget.
  const output = new Uint8Array(2 * MiB)
  let used = 0
  const sink: ImageSink = {
    async write(chunk) {
      if (used + chunk.length > output.length) {
        throw new ImageError('LIMIT_EXCEEDED', 'JPEG exceeds output limit')
      }
      output.set(chunk, used)
      used += chunk.length
    },
    async close() {},
    async abort() {
      used = 0
    },
  }
  const headers = new Headers({ 'Content-Type': 'image/jpeg' })
  if (path === '/jpeg/icc') {
    // Preserving an ICC profile is outside the planner's supported operations.
    await preview.keepIcc().toSink(sink)
  } else {
    const maxWorkingBytes = path === '/jpeg/tight' ? 16 * MiB : 64 * MiB
    const plan = await explainImage(preview, { maxWorkingBytes, destination: 'sink' })
    headers.set('X-Scale-Denominator', String(plan.scaleDenominator))
    headers.set('X-Planned-Bytes', String(plan.workingMemory?.requiredBytes))
    await encodeWithBudget(preview, { maxWorkingBytes, sink })
  }
  return new Response(output.subarray(0, used), { headers })
}

// This local test receives only the fixed fixtures from check.ts.
export default {
  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname
    const length = Number(request.headers.get('Content-Length'))
    if (!Number.isSafeInteger(length) || length < 1 || length > 2 * MiB)
      return new Response('Expected a bounded test fixture', { status: 413 })
    const input = await request.arrayBuffer()
    try {
      if (path.startsWith('/jpeg')) return await thumbnail(input, path)
      const library = path === '/png/default' ? png : path === '/png/tight' ? tight : recovery
      const image = await library.open(input, {
        limits: { maxInputBytes: MiB, maxPixels: 1_000_000 },
        tolerantDecoding: path !== '/png/strict',
      })
      const { data } = await image.toRaw({ format: 'rgba8' })
      return new Response(data.slice())
    } catch (error) {
      if (error instanceof ImageError) return new Response(error.code, { status: 422 })
      throw error
    }
  },
}
