import { mkdir, readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { buildBrowserBundles } from './browser-bundles.ts'

// Both photo specs use an empty document and one bundle. No site or downloaded fixtures.
const outdir = resolve('benchmark/.tmp/browser-photos')
await mkdir(outdir, { recursive: true })
await buildBrowserBundles(outdir, { 'jpegxl-pipeline': 'browser-tests/jpegxl-pipeline-harness.ts' })
const bundle = await readFile(resolve(outdir, 'jpegxl-pipeline.js'))
createServer((request, response) => {
  response.setHeader('cache-control', 'no-store')
  if (request.url === '/jpegxl-pipeline.js') {
    response.writeHead(200, { 'content-type': 'text/javascript' }).end(bundle)
  } else if (request.url === '/' || request.url === '/compatibility.html') {
    response
      .writeHead(200, { 'content-type': 'text/html' })
      .end('<!doctype html><meta charset="utf-8">')
  } else response.writeHead(404).end()
}).listen(Number(process.env.PUREJSIMAGE_BROWSER_PORT ?? '4173'), '127.0.0.1')
