import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { basename } from 'node:path'
import { build } from 'esbuild'

export async function startServer(port = 0) {
  const bundle = await build({
    entryPoints: ['example/browser.ts', 'example/worker.ts'],
    platform: 'browser',
    format: 'esm',
    splitting: true,
    bundle: true,
    minify: true,
    write: false,
    outdir: 'dist-example',
  })
  const files = new Map(
    bundle.outputFiles.map((file) => [`/${basename(file.path)}`, file.contents]),
  )
  const page = await readFile('example/index.html')
  const server = createServer((request, response) => {
    if (request.method === 'POST' && request.url === '/upload') {
      let received = 0
      request.on('data', (chunk: Buffer) => {
        received += chunk.length
      })
      request.on('end', () =>
        response.writeHead(200, { 'Content-Type': 'text/plain' }).end(String(received)),
      )
      return
    }
    if (request.url === '/') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page)
      return
    }
    const file = files.get(request.url ?? '')
    if (file) response.writeHead(200, { 'Content-Type': 'text/javascript' }).end(file)
    else response.writeHead(404).end()
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Could not start local server')
  return { server, url: `http://127.0.0.1:${address.port}/` }
}
