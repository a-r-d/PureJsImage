/** Compare two builds in one browser page. The sample and codec stay in memory. */
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { chromium } from '@playwright/test'
import { build } from 'esbuild'

const [, , baseline, candidate] = process.argv
if (!baseline || !candidate) throw new Error('Pass base and candidate directories')
const rgb = execFileSync('ffmpeg', [
  '-v',
  'error',
  '-i',
  'benchmark/jpegxl/production-program/visual-contrast-20260929/original-im26-1009-center.png',
  '-pix_fmt',
  'rgb24',
  '-f',
  'rawvideo',
  'pipe:1',
])
if (rgb.length !== 768 * 256 * 3) throw new Error('Wrong photo dimensions')
const browser = await chromium.launch({
  chromiumSandbox: true,
  ...(process.env.CHROMIUM_PATH
    ? { executablePath: process.env.CHROMIUM_PATH }
    : { channel: 'chrome' }),
})
try {
  const page = await browser.newPage()
  for (const [name, dir] of [
    ['base', baseline],
    ['ship', candidate],
  ] as const) {
    const bundle = await build({
      stdin: {
        resolveDir: resolve(dir),
        contents: `
 export {jpegxlCodec} from './src/codecs/jpegxl.ts'
 export {defaultImageLimits} from './src/limits.ts'
 export {Uint8ArraySink} from './src/sink.ts'
 `,
      },
      platform: 'browser',
      target: 'es2022',
      format: 'iife',
      globalName: name,
      bundle: true,
      write: false,
    })
    const script = bundle.outputFiles[0]?.text
    if (!script) throw new Error('Missing browser build')
    await page.addScriptTag({ content: script })
  }
  const results = await page.evaluate(async (encoded) => {
    const data = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0))
    const width = 768,
      height = 256
    let reference: Uint8Array | undefined
    const rows = []
    for (let r = -3; r < 6; r++) {
      for (const name of r % 2 === 0 ? ['base', 'ship'] : ['ship', 'base']) {
        const {
          jpegxlCodec,
          defaultImageLimits,
          Uint8ArraySink,
        }: typeof import('../../src/codecs/jpegxl.ts') &
          typeof import('../../src/limits.ts') &
          typeof import('../../src/sink.ts') = Reflect.get(globalThis, name)
        const start = performance.now()
        const sink = new Uint8ArraySink()
        const encoder = await jpegxlCodec.createEncoder?.(sink, {
          width,
          height,
          pixelFormat: 'rgb8',
          colorSemantics: {
            family: 'rgb',
            primaries: 'srgb',
            transfer: { kind: 'srgb' },
            matrix: 'identity',
            range: 'full',
            alpha: 'none',
            provenance: 'assumed-default',
            renderingIntent: 'relative',
          },
          options: { mode: 'lossy', distance: 3, effort: 7, container: false },
          limits: defaultImageLimits,
        })
        if (!encoder) throw new Error('Missing encoder')
        await encoder.write({ x: 0, y: 0, width, height, stride: width * 3, format: 'rgb8', data })
        await encoder.finish()
        const output = sink.toUint8Array()
        const wall = performance.now() - start
        reference ??= output
        if (output.length !== reference.length || output.some((v, i) => v !== reference?.[i]))
          throw new Error('Browser bytes differ')
        rows.push({
          r,
          name,
          wall,
          size: output.length,
          peak: 'managedPeakBytes' in encoder ? encoder.managedPeakBytes : null,
        })
      }
    }
    return rows
  }, rgb.toString('base64'))
  console.log(JSON.stringify({ browser: browser.version(), results }))
} finally {
  await browser.close()
}
