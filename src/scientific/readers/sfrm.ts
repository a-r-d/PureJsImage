import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import type { RasterBlock } from '../../raster.ts'
import { readExactly } from '../../source.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificPlaneReadRequest,
} from '../dataset.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { indexAxis, viewOf } from './microscopy-shared.ts'
import { singleDatasetDocument } from './shared.ts'

export const sfrmReaderDescriptor = Object.freeze({
  id: 'purejsimage/sfrm',
  version: '1.0.0',
  format: 'Bruker SFRM',
  extensions: Object.freeze(['sfrm']),
  mediaTypes: Object.freeze(['application/x-bruker-sfrm']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'single', axes: 'xy' }),
})

const text = new TextDecoder('latin1')
const signature = (bytes: Uint8Array) =>
  /^FORMAT :\s*100\s/.test(text.decode(bytes.subarray(0, 80)))
const padded = (bytes: number) => Math.ceil(bytes / 16) * 16

const readHeader = async (context: ScientificOpenContext) => {
  const { source } = context.primary
  const start = text.decode(await readExactly(source, 0, 240, context))
  const blocks = /^HDRBLKS:\s*(\d+)\s*$/.exec(start.slice(160))
  if (!blocks || !Number(blocks[1])) throw invalidInput('Invalid SFRM HDRBLKS')
  const headerBytes = Number(blocks[1]) * 512
  if (headerBytes > 262144) throw limitExceeded('SFRM header exceeds 256 KiB')
  if (headerBytes % 80 || headerBytes > source.size) throw invalidInput('Invalid SFRM header size')
  const body = start + text.decode(await readExactly(source, 240, headerBytes - 240, context))
  const fields = new Map<string, string>()
  // Only fields affecting this frame are needed. Other fields, including
  // titles and matrices, can occupy several records with the same key.
  const keys = new Set([
    'FORMAT',
    'VERSION',
    'HDRBLKS',
    'NCOLS',
    'NROWS',
    'NPIXELB',
    'NOVERFL',
    'WORDORD',
    'LONGORD',
    'COMPRES',
    'TRAILER',
    'LINEAR',
    'NEXP',
  ])
  for (let pos = 0; pos < body.length; pos += 80) {
    const key = body.slice(pos, pos + 7).trim()
    if (!keys.has(key)) continue
    if (body[pos + 7] !== ':' || fields.has(key)) throw invalidInput(`Invalid SFRM ${key} record`)
    fields.set(key, body.slice(pos + 8, pos + 80).trim())
  }
  const integer = (key: string, slot = 0) => {
    const part = fields.get(key)?.split(/\s+/)[slot]
    if (!part || !/^[+-]?\d+$/.test(part) || !Number.isSafeInteger(Number(part)))
      throw invalidInput(`Missing or invalid SFRM ${key} integer`)
    return Number(part)
  }
  if (integer('FORMAT') !== 100 || integer('VERSION') !== 18)
    throw unsupportedOperation('SFRM requires FORMAT 100 VERSION 18')
  const linear = fields.get('LINEAR')?.split(/\s+/)
  if (
    integer('WORDORD') !== 0 ||
    integer('LONGORD') !== 0 ||
    integer('TRAILER') !== 0 ||
    fields.get('COMPRES') !== 'none' ||
    (linear && (linear.length !== 2 || Number(linear[0]) !== 1 || Number(linear[1]) !== 0))
  )
    throw unsupportedOperation(
      'SFRM requires unscaled little-endian data without compression or trailers',
    )
  const width = integer('NCOLS')
  const height = integer('NROWS')
  const pixels = width * height
  if (width < 1 || height < 1) throw invalidInput('Invalid SFRM geometry')
  if (width > 16384 || height > 16384 || pixels > 67108864)
    throw limitExceeded('SFRM exceeds detector size limits')
  const bytes = integer('NPIXELB')
  const underBytes = integer('NPIXELB', 1)
  if ((bytes !== 1 && bytes !== 2) || ![1, 2, 4].includes(underBytes))
    throw unsupportedOperation('Unsupported SFRM pixel or underflow width')
  const under = integer('NOVERFL')
  const over16 = integer('NOVERFL', 1)
  const over32 = integer('NOVERFL', 2)
  if (under < -1 || over16 < 0 || over32 < 0 || (bytes === 2 ? over16 !== 0 : over32 > over16))
    throw invalidInput('Inconsistent SFRM overflow counts')
  // NOVERFL starts with -1 when there is no underflow scheme. In that
  // case the NEXP baseline must not be applied, even if it is nonzero.
  const baseline = under === -1 ? 0 : integer('NEXP', 2)
  if (baseline < -2147483648 || baseline > 2147483647 - (bytes === 1 ? 255 : 65535))
    throw invalidInput('Invalid SFRM intensity baseline')
  const underflows = Math.max(0, under)
  const corrections = underflows + (bytes === 1 ? over16 : over32)
  if (corrections > pixels) throw invalidInput('SFRM has more corrections than pixels')
  if (corrections > 1048576) throw limitExceeded('SFRM exceeds 1048576 corrected pixels')
  const tableStart = headerBytes + pixels * bytes
  const start16 = padded(underflows * underBytes)
  const start32 = start16 + padded(over16 * 2)
  const tableBytes = start32 + padded(over32 * 4)
  if (source.size !== tableStart + tableBytes)
    throw invalidInput('Invalid SFRM payload or table size')
  return {
    width,
    height,
    bytes,
    headerBytes,
    baseline,
    underBytes,
    underflows,
    over16,
    over32,
    start16,
    start32,
    tableStart,
    tableBytes,
    corrections,
  }
}

// Correction tables hold values in raster order with no pixel addresses.
// Index just those pixels once so later crops can read their exact row spans.
const readCorrections = async (
  context: ScientificOpenContext,
  header: Awaited<ReturnType<typeof readHeader>>,
) => {
  const { source } = context.primary
  const {
    bytes,
    underBytes,
    underflows,
    over16,
    over32,
    start16,
    start32,
    tableStart,
    tableBytes,
    corrections,
  } = header
  const positions = new Uint32Array(corrections)
  const values = new Int32Array(corrections)
  if (!corrections) return { positions, values }
  const scratch = new Uint8Array(tableBytes)
  for (let pos = 0; pos < tableBytes; pos += 131072) {
    throwIfAborted(context.signal)
    scratch.set(
      await readExactly(source, tableStart + pos, Math.min(131072, tableBytes - pos), context),
      pos,
    )
  }
  const table = viewOf(scratch)
  let low = 0
  let mid = 0
  let high = 0
  let corrected = 0
  const marker = bytes === 1 ? 255 : 65535
  const hasOverflows = bytes === 1 ? over16 > 0 : over32 > 0
  for (let pos = header.headerBytes; pos < tableStart; pos += 131072) {
    throwIfAborted(context.signal)
    const base = viewOf(await readExactly(source, pos, Math.min(131072, tableStart - pos), context))
    for (let i = 0; i < base.byteLength; i += bytes) {
      const raw = bytes === 1 ? base.getUint8(i) : base.getUint16(i, true)
      let value: number
      if (raw === 0 && underflows) {
        if (low >= underflows) throw invalidInput('Too many SFRM underflow markers')
        const offset = low++ * underBytes
        value =
          underBytes === 1
            ? table.getInt8(offset)
            : underBytes === 2
              ? table.getInt16(offset, true)
              : table.getInt32(offset, true)
      } else if (raw === marker && hasOverflows) {
        if (bytes === 1 && mid >= over16) throw invalidInput('Too many SFRM byte overflow markers')
        value = bytes === 1 ? table.getUint16(start16 + 2 * mid++, true) : raw
        if (value === 65535 && over32) {
          if (high >= over32) throw invalidInput('Too many SFRM word overflow markers')
          value = table.getInt32(start32 + 4 * high++, true)
        }
        value += header.baseline
        if (value < -2147483648 || value > 2147483647)
          throw invalidInput('Restored SFRM intensity exceeds int32')
      } else continue
      positions[corrected] = (pos - header.headerBytes + i) / bytes
      values[corrected++] = value
    }
  }
  if (low !== underflows || mid !== over16 || high !== over32)
    throw invalidInput('SFRM correction tables disagree with the marker counts')
  return { positions, values }
}

const format = Object.freeze({ sampleType: 'int32', channels: 1, planar: false })

export const sfrmReader: ScientificReader = Object.freeze({
  descriptor: sfrmReaderDescriptor,
  matchesHeader: signature,
  async probe(context: Readonly<ScientificOpenContext>) {
    return { confidence: signature(await context.primary.source.read(0, 80, context)) ? 1 : 0 }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    throwIfAborted(context.signal)
    const header = await readHeader(context)
    const { positions, values } = await readCorrections(context, header)
    throwIfAborted(context.signal)
    const { source } = context.primary
    const { width, height, headerBytes, bytes, baseline, underflows, over16, over32 } = header
    const metadata = { width, height, headerBytes, bytes, baseline, underflows, over16, over32 }
    const descriptor = normalizeScientificDatasetDescriptor({
      schemaVersion: 1,
      axes: [indexAxis('x', width, 'space'), indexAxis('y', height, 'space')],
      sampleType: format.sampleType,
      components: [{ id: 'value', kind: 'intensity' }],
      metadata: { sfrm: metadata },
      capabilities: {
        regionReads: true,
        resolutionLevels: false,
        planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
      },
    })
    return singleDatasetDocument({
      context,
      reader: sfrmReaderDescriptor,
      metadata,
      datasetId: 'image',
      datasetName: 'Detector image',
      dataset: Object.freeze({
        descriptor,
        async *readPlane(
          request: Readonly<ScientificPlaneReadRequest>,
        ): AsyncIterable<RasterBlock> {
          const plane = normalizeScientificPlaneReadRequest(descriptor, request)
          let next = 0
          for (let y = plane.y; y < plane.y + plane.height; y++) {
            throwIfAborted(plane.signal)
            const start = y * width + plane.x
            const row = viewOf(
              await readExactly(source, headerBytes + start * bytes, plane.width * bytes, plane),
            )
            throwIfAborted(plane.signal)
            const data = new Uint8Array(plane.width * 4)
            const out = viewOf(data)
            for (let i = 0; i < plane.width; i++) {
              const raw = bytes === 1 ? row.getUint8(i) : row.getUint16(i * 2, true)
              out.setInt32(i * 4, raw + baseline)
            }
            while (next < positions.length && (positions[next] ?? 0) < start + plane.width) {
              const x = (positions[next] ?? 0) - start
              if (x >= 0) out.setInt32(x * 4, values[next] ?? 0)
              next++
            }
            yield {
              x: plane.x,
              y,
              width: plane.width,
              height: 1,
              stride: data.length,
              format,
              data,
            }
          }
        },
      }),
    })
  },
})
