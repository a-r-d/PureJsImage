import { postThumbnail } from './thumbnail.ts'

export default {
  async fetch(request: Request) {
    if (new URL(request.url).pathname !== '/api/thumbnail') {
      return new Response('Not found', { status: 404 })
    }
    if (request.method !== 'POST') {
      return new Response('Use POST', { status: 405, headers: { Allow: 'POST' } })
    }
    return postThumbnail(request)
  },
}
