import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { parentPort } from 'node:worker_threads'
import { ImageError } from '../src/errors.ts'
import { type RasterBlock, rasterSampleBytes } from '../src/raster.ts'
import { encodeSer, openSer } from '../src/scientific/astronomy/ser.ts'
import { createAsdfReader } from '../src/scientific/readers/asdf.ts'
import { openFits } from '../src/scientific/readers/fits.ts'
import { createXisfReader } from '../src/scientific/readers/xisf.ts'
import { encodeFits, encodeFitsCompressed } from '../src/scientific/writers/fits.ts'
import { MemorySource } from '../src/source.ts'
import {
  copies,
  damagedCopies,
  directoryCopies,
  persistFailure,
  startCase,
} from './error-handling-cases.ts'

const limits = {
  maxWidth: 64,
  maxHeight: 64,
  maxPixels: 4096,
  maxFrames: 8,
  maxDecodedBytes: 65536,
}
const seed = process.env.PUREJSIMAGE_FUZZ_SEED ?? 0x5eed_2026

// Only the pristine seed must succeed. A valid edit may change the measurements.
async function exercise(
  id: string,
  bytes: Uint8Array,
  body: number,
  read: (input: Uint8Array) => Promise<void>,
  end = bytes.length,
) {
  startCase(`${id} original`)
  await read(bytes)
  let accepted = 0
  let attempts = 0
  async function check(input: Uint8Array, truncatedHeader = false) {
    attempts++
    try {
      await read(input)
      assert(!truncatedHeader, `${id} accepted an incomplete header`)
      accepted++
    } catch (error) {
      if (error instanceof ImageError) return
      await persistFailure(input, `${id}-seed-${seed}-case-${attempts}`, error)
      throw error
    }
  }
  for (const input of directoryCopies(id, bytes, body)) await check(input)
  // Don't spend most FITS edits on trailing 2880-byte record padding.
  for (const { input } of damagedCopies(id, bytes.subarray(0, end), copies, body)) {
    await check(end === bytes.length ? input : Buffer.concat([input, bytes.subarray(end)]))
  }
  for (const length of [0, body - 1, end - 1]) {
    startCase(`${id} truncated at ${length}`)
    await check(bytes.subarray(0, length), length < body)
  }
  parentPort?.postMessage({ summary: `${id}: ${accepted}/${attempts} edits decoded` })
}

async function checkPlane(blocks: AsyncIterable<RasterBlock>, width: number, height: number) {
  let pixels = 0
  for await (const block of blocks) {
    try {
      assert(block.width > 0 && block.height > 0)
      assert(block.x >= 0 && block.x + block.width <= width)
      assert(block.y >= 0 && block.y + block.height <= height)
      const count = block.width * block.height
      assert(
        block.data.length >=
          count * block.format.channels * rasterSampleBytes(block.format.sampleType),
      )
      pixels += count
      assert(pixels <= width * height)
    } finally {
      block.release?.()
    }
  }
  assert.equal(pixels, width * height)
}

const dimensions = [16, 12]
const raw = await encodeFits({
  dimensions,
  values: Float64Array.from({ length: 192 }, (_, i) => i - 96),
  bscale: 2,
  bzero: 10,
})
const rice = await encodeFitsCompressed({
  dimensions,
  tile: [9, 7],
  compression: 'RICE_1',
  values: Int16Array.from({ length: 192 }, (_, i) => (i * 43) % 97),
})
const tables = await readFile('tests/fixtures/fits/tables.fits')
for (const [id, bytes, index] of [
  ['fits-scaled', raw, 0],
  ['fits-rice', rice, 1],
  ['fits-binary', tables, 2],
] as const) {
  const hdu = (await openFits(bytes)).hdus[index]
  assert(hdu)
  await exercise(
    id,
    bytes,
    hdu.dataByteOffset,
    async (input) => {
      const doc = await openFits(input, limits)
      if (id === 'fits-binary') {
        const rows = await (await doc.openTable(index)).readRows({ count: 3 })
        assert.equal(rows.length, 3)
      } else {
        const image = await doc.openImage(index)
        await checkPlane(image.readPlane({ z: 0, t: 0 }), image.sizeX, image.sizeY)
      }
    },
    hdu.dataByteOffset + hdu.dataByteLength,
  )
}

const asdf = createAsdfReader({
  limits: { maxElements: 4096, maxBlockBytes: 65536, maxRegionBytes: 65536 },
})
const xisf = createXisfReader({ limits: { maxBlockBytes: 65536 } })
for (const [id, reader, fixture, dataset] of [
  ['asdf-zlib', asdf, 'asdf/zlib.asdf', 'arr'],
  ['asdf-lz4', asdf, 'asdf/lz4.asdf', 'arr'],
  ['asdf-bzp2', asdf, 'asdf/bzp2.asdf', 'arr'],
  ['xisf-zstd', xisf, 'xisf/float64-rgb-zstd.xisf', 'image-0'],
  ['xisf-lz4', xisf, 'xisf/float32-rgb-lz4.xisf', 'image-0'],
] as const) {
  const bytes = await readFile(`tests/fixtures/${fixture}`)
  // ASDF block signature or the attachment offset in the Python XISF fixtures.
  const body = reader === asdf ? bytes.indexOf(Uint8Array.of(211, 66, 76, 75)) : 4096
  await exercise(id, bytes, body, async (input) => {
    const doc = await reader.open({ primary: { id, source: new MemorySource(input) } })
    const ds = await doc.openDataset(dataset)
    await checkPlane(
      ds.readPlane({ displayAxes: ['x', 'y'], fixedIndices: [], width: 8, height: 8 }),
      8,
      8,
    )
  })
}

const ser = await encodeSer({
  layout: 'RGGB',
  width: 8,
  height: 8,
  pixelDepth: 16,
  frameCount: 2,
  frames: [new Uint16Array(64), new Uint16Array(64).fill(1024)],
  startLocal: 621355968000000000n,
  timestamps: [621355968000000000n, 621355968010000000n],
})
await exercise('ser', ser, 178, async (input) => {
  const video = await openSer(input, limits)
  const frame = await video.readFrame(1)
  assert.equal(frame.data.length, video.width * video.height * video.channels)
})
