import express from 'express'
import { thumbnail } from './thumbnail.ts'

const app = express()
app.post('/api/thumbnail', async (request, response) => {
  const result = await thumbnail(
    request.get('Content-Type') ?? null,
    request.get('Content-Length') ?? null,
    // Keep the socket open to send a 413 if we stop reading early.
    request.iterator({ destroyOnReturn: false }),
  )
  for (const [key, value] of result.headers) response.set(key, value)
  response.status(result.status).end(new Uint8Array(await result.arrayBuffer()))
})

app.listen(3000, '127.0.0.1')
