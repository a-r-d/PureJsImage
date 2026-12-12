import { createImageLibrary, ImageError } from 'purejsimage/browser'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const limits = { maxInputBytes: 2_000_000, maxPixels: 4_000_000 }

export async function thumbnail(
  contentType: string | null,
  contentLength: string | null,
  body: AsyncIterable<unknown> | null,
): Promise<Response> {
  if (contentType?.split(';', 1)[0]?.trim().toLowerCase() !== 'image/jpeg') {
    return new Response('Send image/jpeg', { status: 415 })
  }
  if (contentLength !== null && !/^\d+$/.test(contentLength)) {
    return new Response('Invalid Content-Length', { status: 400 })
  }
  const capacity = contentLength === null ? limits.maxInputBytes : Number(contentLength)
  if (capacity > limits.maxInputBytes) return new Response('JPEG too large', { status: 413 })
  if (!body || !capacity) return new Response('Missing JPEG', { status: 400 })

  // Reserve at most one input buffer. Count bytes even when the client sent a length.
  const input = new Uint8Array(capacity)
  let size = 0
  try {
    for await (const chunk of body) {
      if (!(chunk instanceof Uint8Array)) return new Response('Expected bytes', { status: 400 })
      if (size + chunk.length > limits.maxInputBytes) {
        return new Response('JPEG too large', { status: 413 })
      }
      if (size + chunk.length > capacity) return new Response('Wrong length', { status: 400 })
      input.set(chunk, size)
      size += chunk.length
    }
  } catch {
    return new Response('Upload interrupted', { status: 400 })
  }
  if (!size || (contentLength !== null && size !== capacity)) {
    return new Response('Incomplete upload', { status: 400 })
  }

  try {
    const image = await images.open(input.subarray(0, size), { limits })
    const jpeg = await image
      .autoOrient()
      .resize({ width: 320, height: 320, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 80 })
      .toUint8Array()
    return new Response(jpeg.slice(), {
      headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' },
    })
  } catch (error) {
    if (!(error instanceof ImageError)) return new Response('Thumbnail failed', { status: 500 })
    if (error.code === 'LIMIT_EXCEEDED') return new Response('Image too large', { status: 413 })
    return new Response('Cannot decode this JPEG', { status: 422 })
  }
}

export function postThumbnail(request: Request) {
  return thumbnail(
    request.headers.get('Content-Type'),
    request.headers.get('Content-Length'),
    request.body,
  )
}
