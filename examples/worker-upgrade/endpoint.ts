import type { Request } from '@cloudflare/workers-types'

export const limits = { maxInputBytes: 2_000_000, maxPixels: 12_000_000 }
export const maxBytes = 100_000
export const size = { width: 960, height: 960, fit: 'inside', withoutEnlargement: true } as const

type Preview = { data: Uint8Array; quality: number; attempts: number }

export function endpoint(render: (input: Uint8Array) => Promise<Preview>) {
  return {
    async fetch(request: Request): Promise<Response> {
      if (request.method !== 'POST') {
        return new Response('Use POST', { status: 405, headers: { Allow: 'POST' } })
      }
      const type = request.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase()
      if (type !== 'image/jpeg') return new Response('Send image/jpeg', { status: 415 })

      // Count the stream as well. The header can be absent or wrong.
      const length = request.headers.get('Content-Length')
      if (length !== null && !/^\d+$/.test(length)) {
        return new Response('Invalid length', { status: 400 })
      }
      const capacity = length === null ? limits.maxInputBytes : Number(length)
      if (capacity > limits.maxInputBytes) return new Response('Upload too large', { status: 413 })
      if (!request.body || !capacity) return new Response('Missing JPEG', { status: 400 })
      const bytes = new Uint8Array(capacity)
      let used = 0
      try {
        for await (const chunk of request.body) {
          if (used + chunk.byteLength > limits.maxInputBytes) {
            return new Response('Upload too large', { status: 413 })
          }
          if (used + chunk.byteLength > capacity)
            return new Response('Wrong length', { status: 400 })
          bytes.set(chunk, used)
          used += chunk.byteLength
        }
      } catch {
        return new Response('Upload interrupted', { status: 400 })
      }
      if (!used || (length !== null && used !== capacity)) {
        return new Response('Incomplete upload', { status: 400 })
      }

      try {
        const { data, quality, attempts } = await render(bytes.subarray(0, used))
        if (data.byteLength > maxBytes) return new Response('Preview too large', { status: 413 })
        return new Response(data.slice(), {
          headers: {
            'Content-Type': 'image/jpeg',
            'Cache-Control': 'no-store',
            'X-Quality': String(quality),
            'X-Attempts': String(attempts),
          },
        })
      } catch (error) {
        if (error instanceof Error && 'code' in error) {
          switch (error.code) {
            case 'LIMIT_EXCEEDED':
              return new Response('Image limit exceeded', { status: 413 })
            case 'UNSUPPORTED_FORMAT':
              return new Response('Send a JPEG', { status: 415 })
            case 'INVALID_INPUT':
            case 'TRUNCATED_INPUT':
            case 'UNSUPPORTED_OPERATION':
              return new Response('Cannot read this JPEG', { status: 422 })
          }
        }
        return new Response('Preview failed', { status: 500 })
      }
    },
  }
}
