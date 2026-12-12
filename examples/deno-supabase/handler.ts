import { ImageError } from 'purejsimage/browser'
import { limits, previews } from './previews.ts'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

async function upstreamError(response: Response, message: string, fallback: 401 | 404 | 502) {
  await response.body?.cancel()
  if (response.status === 429) {
    const retryAfter = response.headers.get('Retry-After')
    const headers = new Headers()
    if (retryAfter) headers.set('Retry-After', retryAfter)
    return new Response('Too many requests', { status: 429, headers })
  }
  return new Response(message, { status: response.status >= 500 ? 502 : fallback })
}

async function readOriginal(response: Response) {
  if (!response.ok || !response.body) {
    return upstreamError(response, 'Original unavailable', 404)
  }
  if (response.headers.get('content-type')?.split(';')[0] !== 'image/jpeg') {
    await response.body.cancel()
    return new Response('Expected image/jpeg', { status: 415 })
  }

  // Count the actual bytes even if Storage sends no Content-Length.
  const bytes = new Uint8Array(limits.maxInputBytes)
  let used = 0
  for await (const chunk of response.body) {
    if (chunk.length > bytes.length - used) return new Response('JPEG too large', { status: 413 })
    bytes.set(chunk, used)
    used += chunk.length
  }
  return bytes.subarray(0, used)
}

export function createHandler(project: string, publishableKey: string) {
  if (!project || !publishableKey.startsWith('sb_publishable_')) {
    throw new Error('Set the project URL and publishable key')
  }
  return async (request: Request): Promise<Response> => {
    if (request.method !== 'POST') {
      return new Response('Use POST', { status: 405, headers: { Allow: 'POST' } })
    }
    const authorization = request.headers.get('Authorization')
    if (!authorization || !/^Bearer \S+$/.test(authorization)) {
      return new Response('Sign in first', { status: 401 })
    }
    const photo = new URL(request.url).searchParams.get('photo')
    if (!photo || !uuid.test(photo)) return new Response('Invalid photo ID', { status: 400 })

    const headers = { apikey: publishableKey, authorization }
    try {
      const auth = await fetch(`${project}/auth/v1/user`, { headers, redirect: 'error' })
      if (!auth.ok) return await upstreamError(auth, 'Cannot verify session', 401)
      const user: unknown = await auth.json()
      if (
        !user ||
        typeof user !== 'object' ||
        !('id' in user) ||
        typeof user.id !== 'string' ||
        !uuid.test(user.id)
      ) {
        return new Response('Invalid session', { status: 401 })
      }

      // Only Auth supplies the user ID. The caller cannot name a bucket or a file.
      const folder = `${user.id}/${photo}`
      const storage = `${project}/storage/v1/object`
      const original = await fetch(`${storage}/authenticated/photos/${folder}/original.jpg`, {
        headers,
        redirect: 'error',
      })
      const bytes = await readOriginal(original)
      if (bytes instanceof Response) return bytes

      const outputs = await previews(bytes)
      const paths: string[] = []
      for (const [name, data] of Object.entries(outputs)) {
        const path = `${folder}/${name}.jpg`
        const saved = await fetch(`${storage}/photos/${path}`, {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'image/jpeg', 'x-upsert': 'true' },
          body: data.slice(),
          redirect: 'error',
        })
        if (!saved.ok) return await upstreamError(saved, 'Preview upload failed', 502)
        const receipt: unknown = await saved.json()
        if (
          !receipt ||
          typeof receipt !== 'object' ||
          !('Key' in receipt) ||
          receipt.Key !== `photos/${path}`
        ) {
          return new Response('Unexpected upload receipt', { status: 502 })
        }
        paths.push(path)
      }
      return Response.json({ paths })
    } catch (error) {
      if (error instanceof ImageError) {
        if (error.code === 'LIMIT_EXCEEDED') return new Response('Image too large', { status: 413 })
        return new Response('Cannot read JPEG', { status: 422 })
      }
      return new Response('Preview request failed', { status: 502 })
    }
  }
}
