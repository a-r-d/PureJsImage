import type { Request } from '@cloudflare/workers-types'
import { createImageLibrary, ImageError } from 'purejsimage/browser'
import { jpegCodec } from 'purejsimage/codecs/jpeg'
import { webpCodec } from 'purejsimage/codecs/webp'

const images = createImageLibrary([webpCodec, jpegCodec])

// Local test handler. The test supplies a known, fixed-length WebP request.
export default {
  async fetch(request: Request): Promise<Response> {
    const maxInputBytes = 8 * 1024 * 1024
    const length = Number(request.headers.get('Content-Length'))
    if (!Number.isSafeInteger(length) || length < 1 || length > maxInputBytes) {
      return new Response('Expected a bounded test fixture', { status: 413 })
    }
    const path = new URL(request.url).pathname
    try {
      const image = await images.open(await request.arrayBuffer(), {
        limits: {
          maxWidth: 4096,
          maxHeight: 4096,
          maxPixels: 2_500_000,
          maxFrames: 1,
          maxDecodedBytes: 10_000_000,
          maxInputBytes,
          maxWebpHuffmanBytes: path === '/restricted' ? 1 : 2 * 1024 * 1024,
        },
      })
      // A preview can skip the full RGBA allocation needed for custom pixel edits.
      let source = image
      if (path === '/pixels' || path === '/from-pixels') {
        const pixels = await image.toRaw({ format: 'rgba8' })
        if (path === '/pixels') return new Response(pixels.data.slice())
        source = images.fromRaw(pixels.data, {
          width: pixels.width,
          height: pixels.height,
          format: 'rgba8',
          ownership: 'borrow',
        })
      }
      const jpeg = await source
        .resize({ width: 960, height: 960, fit: 'inside', withoutEnlargement: true })
        .jpeg({ background: '#ffffff', quality: 80 })
        .toUint8Array()
      return new Response(jpeg.slice(), { headers: { 'Content-Type': 'image/jpeg' } })
    } catch (error) {
      if (error instanceof ImageError && error.code === 'LIMIT_EXCEEDED') {
        return new Response(error.code, { status: 413 })
      }
      throw error
    }
  },
}
