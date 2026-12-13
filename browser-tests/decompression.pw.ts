import { readFileSync } from 'node:fs'
import { zstdDecompressSync } from 'node:zlib'
import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

test('checks a multi-block Zstd frame, overlapping LZ4 and bitshuffled Blosc in the browser', async ({
  page,
}) => {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
 export {decodeZstd} from './src/compression/zstd/index.ts'
 export {decodeLz4Block} from './src/compression/lz4/block.ts'
 export {decodeBlosc} from './src/zarr/blosc.ts'`,
    },
    platform: 'browser',
    format: 'iife',
    globalName: 'codecs',
    bundle: true,
    write: false,
  })
  const script = bundle.outputFiles[0]?.text
  if (!script) throw new Error('Missing browser bundle')
  await page.addScriptTag({ content: script })
  const frame = readFileSync('tests/fixtures/zstd-entropy-multiblock.zst')
  // Existing numcodecs Blosc fixture, shared with the Node regression test.
  const blosc = Buffer.from(
    '02019404000100000001000041000000140000002900000028b52ffd600000fd0000400000aacc00ffffff0ba0a0f801b003f321a2235156840e0f779b6597cf0e',
    'hex',
  )
  const result = await page.evaluate(
    async ({ encoded, expected, chunk }) => {
      const {
        decodeZstd,
        decodeLz4Block,
        decodeBlosc,
      }: typeof import('../src/compression/zstd/index.ts') &
        typeof import('../src/compression/lz4/block.ts') &
        typeof import('../src/zarr/blosc.ts') = Reflect.get(globalThis, 'codecs')
      const bytes = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
      const frame = bytes(encoded)
      const ref = bytes(expected)
      const output = decodeZstd(frame)
      const index = frame.length - 1
      frame[index] = (frame[index] ?? 0) ^ 1
      let rejected = false
      try {
        decodeZstd(frame)
      } catch (error) {
        rejected = error instanceof Error && error.message.includes('checksum mismatch')
      }
      const lz = decodeLz4Block(Uint8Array.of(0x3f, 65, 66, 67, 3, 0, 44, 0x50, 1, 2, 3, 4, 5), {
        maxOutputBytes: 71,
      })
      const data = await decodeBlosc(bytes(chunk), { maxOutputBytes: 256 })
      return {
        equal: output.length === ref.length && output.every((v, i) => v === ref[i]),
        rejected,
        period: new TextDecoder().decode(lz.subarray(0, 66)),
        transpose: data.length === 256 && data.every((x, i) => x === i % 16),
      }
    },
    {
      encoded: frame.toString('base64'),
      expected: zstdDecompressSync(frame).toString('base64'),
      chunk: blosc.toString('base64'),
    },
  )
  expect(result).toEqual({ equal: true, rejected: true, period: 'ABC'.repeat(22), transpose: true })
})
