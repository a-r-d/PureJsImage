// One isolated observation. See docs/node-26-improvements.md for the paired protocol.
import { createHash } from 'node:crypto'
import { scientificDatasetToNumericTileSource } from '../../src/scientific/numeric-tile.ts'
import { npyReader } from '../../src/scientific/readers/npy.ts'
import { xisfReader } from '../../src/scientific/readers/xisf.ts'
import { MemorySource } from '../../src/source.ts'
import { CountingImageSource } from '../scientific-readers/sources.ts'

const workload = process.argv[2]
if (
  workload !== 'float16' &&
  workload !== 'uint16' &&
  workload !== 'base64' &&
  workload !== 'hex' &&
  workload !== 'statistics'
)
  throw new Error('Select float16, uint16, base64, hex or statistics')
const mode = process.argv[3] ?? 'warm'
if (mode !== 'cold' && mode !== 'warm') throw new Error('Select cold or warm')
if (!global.gc) throw new Error('Run with node --expose-gc')

const width = 1024
const height = 1024
const count = width * height
const hash = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')

const npy = (half: boolean) => {
  const bytes = Buffer.alloc(128 + count * 2)
  bytes.write('\x93NUMPY\x01\x00', 'latin1')
  bytes.writeUInt16LE(118, 8)
  const header = `{'descr': '<${half ? 'f2' : 'u2'}', 'fortran_order': False, 'shape': (${height}, ${width}), }`
  bytes.write(`${header.padEnd(117)}\n`, 10)
  const expected = half ? new Float32Array(count) : new Uint16Array(count)
  for (let i = 0; i < count; i++) {
    // Vary the significand and exponent across the finite normal range.
    const bits = 1024 + ((i * 7919) % (30 * 1024))
    bytes.writeUInt16LE(bits, 128 + i * 2)
    expected[i] = half ? 2 ** ((bits >>> 10) - 15) * (1 + (bits & 1023) / 1024) : bits
  }
  return {
    bytes,
    digest: hash(new Uint8Array(expected.buffer)),
    reader: npyReader,
    id: 'array',
    axes: ['axis1', 'axis0'] as const,
    type: half ? 'float32' : 'uint16',
  }
}

const xisf = (encoding: 'base64' | 'hex') => {
  const raw = Buffer.alloc(count)
  for (let i = 0; i < count; i++) raw[i] = (i * 173 + (i >>> 8)) & 255
  const xml = `<xisf version="1.0"><Image geometry="${width}:${height}:1" sampleFormat="UInt8" location="inline:${encoding}">${raw.toString(encoding)}</Image></xisf>`
  const bytes = Buffer.alloc(16 + xml.length)
  bytes.write('XISF0100')
  bytes.writeUInt32LE(xml.length, 8)
  bytes.write(xml, 16)
  return {
    bytes,
    digest: hash(raw),
    reader: xisfReader,
    id: 'image-0',
    axes: ['x', 'y'] as const,
    type: 'uint8',
  }
}

const input =
  workload === 'base64' || workload === 'hex' ? xisf(workload) : npy(workload !== 'uint16')
const inputDigest = hash(input.bytes)
const measure =
  workload === 'statistics'
    ? (await import('../../src/scientific/render.ts')).measureScientificPlane
    : undefined

const read = async () => {
  const source = new CountingImageSource(new MemorySource(input.bytes))
  const doc = await input.reader.open({ primary: { id: 'input', source } })
  const dataset = await doc.openDataset(input.id)
  if (measure) {
    const measurement = await measure(dataset, {
      plane: { displayAxes: input.axes, fixedIndices: [] },
      range: { mode: 'dataset' },
      statistics: { mean: true, standardDeviation: true, invalidSamples: true },
    })
    return { source, measurement }
  }
  const tiles = scientificDatasetToNumericTileSource(dataset)
  const output = new Uint8Array(
    count * (input.type === 'float32' ? 4 : input.type === 'uint16' ? 2 : 1),
  )
  let rows = 0
  let maximumTileBytes = 0
  for await (const tile of tiles.readNumericTiles({ displayAxes: input.axes, fixedIndices: [] })) {
    try {
      if (
        tile.sampleType !== input.type ||
        tile.width !== width ||
        tile.x !== 0 ||
        tile.y !== rows ||
        tile.componentCount !== 1 ||
        tile.rowStrideElements !== width ||
        tile.data.length !== width * tile.height
      )
        throw new Error('Unexpected sample layout')
      const data = new Uint8Array(tile.data.buffer, tile.data.byteOffset, tile.data.byteLength)
      maximumTileBytes = Math.max(maximumTileBytes, data.byteLength)
      output.set(data, rows * width * tile.data.BYTES_PER_ELEMENT)
      rows += tile.height
    } finally {
      tile.release()
    }
  }
  if (rows !== height) throw new Error('Incomplete plane')
  return { source, output, maximumTileBytes }
}

if (mode === 'warm') {
  for (let i = 0; i < 5; i++) await read()
}
global.gc({ type: 'major', execution: 'sync', flavor: 'last-resort' })
const before = process.memoryUsage()
const start = performance.now()
const result = await read()
const wallMilliseconds = performance.now() - start
const processPeakRssBytes = process.resourceUsage().maxRSS * 1024
const after = process.memoryUsage()
// The statistics digest covers the original full range, Welford results, counts and selection.
const expectedDigest =
  workload === 'statistics'
    ? 'a5dacc44e7bea856a266d82ea2663e08f594ce2606cd4ae4bd037b3d2a76289b'
    : input.digest
const output = result.output ?? new TextEncoder().encode(JSON.stringify(result.measurement))
const digest = hash(output)
if (digest !== expectedDigest) throw new Error('Incorrect decoded samples or statistics')
const { readCalls, requestedBytes, returnedBytes, uniqueSourceBytesTouched } =
  result.source.snapshot
console.log(
  JSON.stringify({
    workload,
    mode,
    node: process.version,
    v8: process.versions.v8,
    arch: process.arch,
    inputDigest,
    digest,
    wallMilliseconds,
    megaSamplesPerSecond: count / (1000 * wallMilliseconds),
    before,
    after,
    processPeakRssBytes,
    protectedMetrics: {
      readCalls,
      requestedBytes,
      returnedBytes,
      uniqueSourceBytesTouched,
      maximumTileBytes: result.maximumTileBytes,
      outputBytes: output.byteLength,
    },
  }),
)
