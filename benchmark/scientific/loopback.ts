import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { pipeline } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'

/** Private single-object fixture server. Only strict closed byte ranges are accepted. */
export async function serveFixture(path: string, expectedSha256: string, latencyMs = 0) {
  if (!Number.isSafeInteger(latencyMs) || latencyMs < 0 || latencyMs > 250)
    throw new Error('Expected a simulated delay from 0 to 250 ms')
  let requests = 0
  let transferBytes = 0
  const { size } = await stat(path)
  const hash = createHash('sha256')
  await pipeline(createReadStream(path), hash)
  const digest = hash.digest('hex')
  if (digest !== expectedSha256) throw new Error('Input SHA-256 does not match the pinned file')
  const server = createServer(async (request, response) => {
    const range = /^bytes=(\d+)-(\d+)$/u.exec(request.headers.range ?? '')
    const start = Number(range?.[1])
    const end = Number(range?.[2])
    if (
      request.method !== 'GET' ||
      request.url !== '/input' ||
      !range ||
      start > end ||
      end >= size
    ) {
      response.writeHead(416).end()
      return
    }
    if (latencyMs) await delay(latencyMs)
    requests++
    transferBytes += end - start + 1
    response.writeHead(206, {
      'Accept-Ranges': 'bytes',
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Content-Length': end - start + 1,
      ETag: `"${digest}"`,
    })
    try {
      await pipeline(createReadStream(path, { start, end }), response)
    } catch {
      response.destroy()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    throw new Error('Could not listen on the loopback interface')
  }
  return {
    url: `http://127.0.0.1:${address.port}/input`,
    get stats() {
      return { requests, transferBytes }
    },
    async close() {
      server.close()
      await once(server, 'close')
    },
  }
}
