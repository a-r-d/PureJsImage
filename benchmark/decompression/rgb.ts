// Compare the Zstd decoder on identical frames with and without a content checksum.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { constants, zstdCompressSync } from 'node:zlib'
import sharp from 'sharp'
import { decodeZstd as current } from '../../src/compression/zstd/decode.ts'

const baseDirectory = process.argv[2]
if (!baseDirectory) throw new Error('Expected a baseline checkout')
const modulePath = resolve(baseDirectory, 'src/compression/zstd/decode.ts')
const { decodeZstd: base }: typeof import('../../src/compression/zstd/decode.ts') = await import(
  pathToFileURL(modulePath).href
)

for (const file of [
  'docs-astro/public/assets/readme/hubble-galaxy.jpg',
  'benchmark/corpus/files/wpt-webcodecs-mozjpeg-rgb.jpg',
  'benchmark/jpegxl/production-program/visual-contrast-20260929/original-im26-1009-center.png',
]) {
  const raw = await sharp(file).removeAlpha().toColourspace('srgb').raw().toBuffer()
  const options = { expectedOutputBytes: raw.length, maxOutputBytes: raw.length }
  for (const checksum of [false, true]) {
    const bytes = zstdCompressSync(raw, {
      params: {
        [constants.ZSTD_c_checksumFlag]: Number(checksum),
        [constants.ZSTD_c_compressionLevel]: 3,
      },
    })
    const baseMs: number[] = []
    const currentMs: number[] = []
    for (let round = -3; round < 9; round++) {
      for (const decode of round % 2 ? [current, base] : [base, current]) {
        const start = performance.now()
        const pixels = decode(bytes, options)
        const ms = performance.now() - start
        assert(raw.equals(pixels), `Decoded pixels differ for ${file}`)
        if (round >= 0) (decode === base ? baseMs : currentMs).push(ms)
      }
    }
    console.log(
      JSON.stringify({
        file,
        bytes: bytes.length,
        rawBytes: raw.length,
        checksum,
        hash: createHash('sha256').update(raw).digest('hex'),
        baseMs,
        currentMs,
      }),
    )
  }
}
