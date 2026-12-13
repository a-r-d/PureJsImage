// The two unmodified lunar recordings are pinned in docs/astronomy-ser.md.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  formatSerTimestamp,
  openSer,
  rankSerFrames,
  stackSerFrames,
} from '../../src/scientific/astronomy/ser.ts'

const directory = process.argv[2]
if (!directory) throw new Error('Pass the directory containing both lunar recordings')
const cases = [
  [
    '8bit_mono.ser',
    '9becb44dac8fdebcd05789096bc998ca5cd3598d1a7138eab86d20b7657b29c4',
    [10, 11, 9, 4, 8, 19, 6, 7, 3, 16, 15, 18, 17, 5, 2, 0, 14, 13, 12, 1],
    '8214442ce5d93ccd5118429081dd027e44f1603d645b5f394c16b19e9e0dbbb5',
  ],
  [
    '16bit_mono.ser',
    '2468baef4f2f1a307418e2722e6fe6cbab5e3f129e23d1ee8601fd8190cd6506',
    [13, 10, 11, 9, 14, 16, 17, 12, 15, 7, 18, 8, 6, 19, 5, 1, 0, 2, 3, 4],
    '43820987b37e545ebb2c3fa724699e3dbb70835a474400f3cadcaa53544f8aa0',
  ],
] as const
for (const [name, sampleHash, rankingOrder, hash] of cases) {
  const bytes: Buffer = await readFile(join(directory, name))
  assert.equal(createHash('sha256').update(bytes).digest('hex'), hash)
  let calls = 0,
    readBytes = 0
  const source = {
    size: bytes.length,
    async read(offset: number, length: number) {
      calls++
      readBytes += length
      return bytes.subarray(offset, offset + length)
    },
  }
  const start = performance.now()
  const video = await openSer(source)
  const first = await video.readFrame(0, { region: { x: 12, y: 15, width: 40, height: 20 } })
  const cutout = performance.now() - start
  const region = { ms: cutout, readBytes, calls }
  assert.equal(readBytes, 178 + 40 * 20 * (video.pixelDepth / 8) + 8)
  assert.equal(first.timestampUtc, video.startUtc)
  assert.equal(video.frameCount, 20)
  const rankedStart = performance.now()
  const ranking = await rankSerFrames(video)
  const ranked = performance.now()
  assert.deepEqual(
    ranking.map(({ index }) => index),
    rankingOrder,
  )
  const indices = ranking.slice(0, 5).map(({ index }) => index)
  const result = await stackSerFrames(video, indices, { maxShift: 6, tileSize: 768 })
  const stacked = performance.now()
  assert.ok(result.coverage.every((n) => n >= 1 && n <= 5))
  // Compare all values with the bytes in the original SER, independent of openSer.
  const { width, height } = video
  // PlanetarySystemStacker 1.1 read_frame_raw (automatic shifts disabled).
  const digest = createHash('sha256')
  const verify = await openSer(bytes)
  for await (const frame of verify.frames()) {
    if (frame.data instanceof Uint8Array) digest.update(frame.data)
    else {
      const little = new Uint8Array(frame.data.byteLength)
      const view = new DataView(little.buffer)
      for (let i = 0; i < frame.data.length; i++) view.setUint16(i * 2, frame.data[i] ?? 0, true)
      digest.update(little)
    }
  }
  assert.equal(digest.digest('hex'), sampleHash)
  const sum = new Float64Array(width * height)
  const coverage = new Uint8Array(width * height)
  for (const { index, dx, dy } of result.shifts) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const u = x + dx,
          v = y + dy
        if (u < 0 || u >= width || v < 0 || v >= height) continue
        const sourcePixel = index * width * height + u + v * width
        const sample =
          video.pixelDepth === 8
            ? bytes.readUInt8(178 + sourcePixel)
            : bytes.readUInt16LE(178 + 2 * sourcePixel)
        const i = y * width + x
        sum[i] = (sum[i] ?? 0) + sample
        coverage[i] = (coverage[i] ?? 0) + 1
      }
    }
  }
  assert.ok(result.data.every((value, i) => value === (sum[i] ?? 0) / (coverage[i] ?? 0)))
  assert.ok(result.coverage.every((value, i) => value === coverage[i]))
  console.log(
    JSON.stringify({
      node: process.version,
      name,
      hash,
      sampleHash,
      width,
      height,
      utc: formatSerTimestamp(video.startUtc),
      frameCount: video.frameCount,
      region,
      rankMs: ranked - rankedStart,
      stackMs: stacked - ranked,
      readBytes,
      calls,
      shifts: result.shifts,
      verifiedPixels: sum.length,
      maxRSS: process.resourceUsage().maxRSS,
    }),
  )
}
