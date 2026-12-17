import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import type { RasterBlock } from '../../raster.ts'
import { type ImageSource, readExactly } from '../../source.ts'
import {
  type NormalizedScientificPlaneReadRequest,
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificPlaneReadRequest,
} from '../dataset.ts'
import { detectorAxis } from '../formats/edf-smv.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { viewOf } from './microscopy-shared.ts'
import { singleDatasetDocument } from './shared.ts'

export const mar345ReaderDescriptor = Object.freeze({
  id: 'purejsimage/mar345',
  version: '1.0.0',
  format: 'MAR345',
  extensions: Object.freeze([
    'mar345',
    'mar1200',
    'mar1600',
    'mar1800',
    'mar2000',
    'mar2300',
    'mar2400',
    'mar2560',
    'mar3000',
    'mar3450',
  ]),
  mediaTypes: Object.freeze(['application/x-mar345']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'single', axes: 'xy' }),
})

const decoder = new TextDecoder('latin1')
const signature = (bytes: Uint8Array) => {
  if (bytes.length < 140) return false
  const data = viewOf(bytes)
  return (
    (data.getUint32(0, true) === 1234 || data.getUint32(0) === 1234) &&
    (decoder.decode(bytes.subarray(128, 140)) === 'mar research' ||
      decoder.decode(bytes.subarray(64, 76)) === 'mar research')
  )
}

// https://www.marxperts.com/man/html/mar345_formats.html
const readHeader = async (context: ScientificOpenContext) => {
  const { source } = context.primary
  const bytes = await readExactly(source, 0, 4096, context)
  if (!signature(bytes)) throw invalidInput('Invalid MAR345 header')
  const data = viewOf(bytes)
  const little = data.getUint32(0, true) === 1234
  const field = (word: number) => data.getInt32(word * 4, little)
  if (field(3) !== 1) throw unsupportedOperation('MAR345 requires compressed image mode')
  const width = field(1)
  const highCount = field(2)
  const pixels = field(5)
  const height = pixels / width
  if (width < 2 || !Number.isInteger(height) || height < 1 || highCount < 0 || highCount > pixels)
    throw invalidInput('Invalid MAR345 detector dimensions or HIGH count')
  if (width > 8192 || height > 8192 || pixels > 16777216 || highCount > 1048576)
    throw limitExceeded('MAR345 exceeds detector size or HIGH table limits')
  const pixelX = field(6)
  const pixelY = field(7)
  const wavelengthAngstrom = field(8) / 1000000
  const distanceMm = field(9) / 1000
  if (pixelX < 0 || pixelY < 0) throw invalidInput('Invalid MAR345 pixel pitch')
  const records = new Map<string, string>()
  let ended = false
  for (let pos = 64; pos < 4096; pos += 64) {
    const line = decoder.decode(bytes.subarray(pos, pos + 64)).trim()
    if (line === 'END OF HEADER') {
      ended = true
      break
    }
    const key = line.split(/\s/, 1)[0]
    if (key !== 'FORMAT' && key !== 'HIGH' && key !== 'PIXEL') continue
    if (records.has(key)) throw invalidInput(`Duplicate MAR345 ${key} record`)
    records.set(key, line.slice(key.length).trim().replace(/\s+/g, ' '))
  }
  if (
    !ended ||
    records.get('FORMAT') !== `${width} PCK ${pixels}` ||
    records.get('HIGH') !== String(highCount) ||
    (records.has('PIXEL') && records.get('PIXEL') !== `LENGTH ${pixelX} HEIGHT ${pixelY}`)
  )
    throw invalidInput('Inconsistent MAR345 header records')
  // Some rectangular detector exports omit the last HIGH record's padding.
  const tableEnd = 4096 + highCount * 8
  if (tableEnd >= source.size) throw invalidInput('Missing MAR345 packed image')
  const tail = await readExactly(source, tableEnd, Math.min(128, source.size - tableEnd), context)
  const padding = tail[0] === 10 ? 0 : (64 - (tableEnd % 64)) % 64
  if (tail.subarray(0, padding).some((byte) => byte !== 0))
    throw invalidInput('Invalid MAR345 HIGH padding')
  const marker = decoder.decode(tail.subarray(padding))
  if (marker.startsWith('\nCCP4 packed image V2'))
    throw unsupportedOperation('MAR345 PCK v2 is unsupported')
  const packed = /^\nCCP4 packed image, X: +(\d+), Y: +(\d+)\n/.exec(marker)
  if (!packed || Number(packed[1]) !== width || Number(packed[2]) !== height)
    throw invalidInput('Inconsistent MAR345 PCK dimensions')
  const offset = tableEnd + padding + packed[0].length
  const size = source.size - offset
  if (
    size < Math.ceil((Math.ceil(pixels / 128) * 6) / 8) ||
    size > Math.ceil((pixels * 38) / 8) + 1
  )
    throw invalidInput('Invalid MAR345 packed payload size')

  // HIGH addresses are one-based in the vendor specification. These values
  // replace final pixels and must never enter the signed 16-bit predictor.
  const highs = new Uint32Array(highCount * 2)
  let previous = 0
  for (let start = 4096; start < tableEnd; start += 65536) {
    throwIfAborted(context.signal)
    const chunk = viewOf(
      await readExactly(source, start, Math.min(65536, tableEnd - start), context),
    )
    for (let i = 0; i < chunk.byteLength; i += 8) {
      const p = (start - 4096 + i) / 4
      const address = chunk.getUint32(i, little)
      const value = chunk.getUint32(i + 4, little)
      if (address <= previous || address > pixels || value <= 65535)
        throw invalidInput('Invalid MAR345 HIGH address or intensity')
      highs[p] = address - 1
      highs[p + 1] = value
      previous = address
    }
  }
  return {
    width,
    height,
    pixels,
    highs,
    offset,
    pixelX,
    pixelY,
    highCount,
    byteOrder: little ? 'little-endian' : 'big-endian',
    wavelengthAngstrom,
    distanceMm,
  }
}

const raster = Object.freeze({ sampleType: 'uint32', channels: 1, planar: false })
const bitWidths = [0, 4, 5, 6, 7, 8, 16, 32]

async function* unpack(
  source: ImageSource,
  header: Awaited<ReturnType<typeof readHeader>>,
  plane: NormalizedScientificPlaneReadRequest,
): AsyncIterable<RasterBlock> {
  const { width, pixels, highs } = header
  // The four neighbors are the previous pixel and three samples from
  // width+1 through width-1 positions back in the linear PCK stream.
  const history = new Int16Array(width + 1)
  let previous = 0
  let slot = 0
  let index = 0
  let high = 0
  let y = 0
  let rowStart = plane.y * width + plane.x
  let row = new Uint8Array(plane.width * 4)
  let output = viewOf(row)
  let offset = header.offset
  let bytes: Uint8Array = new Uint8Array()
  let bit = 0
  const read = (n: number) => {
    let value = 0
    for (let shift = 0; shift < n; ) {
      const count = Math.min(n - shift, 8 - (bit & 7))
      const byte = bytes[bit >>> 3] ?? 0
      value |= ((byte >>> (bit & 7)) & ((1 << count) - 1)) << shift
      bit += count
      shift += count
    }
    return value
  }
  while (index < pixels) {
    // A group contains at most 128 deltas of 32 bits. On refill, reread
    // only its partial tail, retaining the bit offset in the first byte.
    if (bytes.length * 8 - bit < 4102 && offset + bytes.length < source.size) {
      throwIfAborted(plane.signal)
      offset += bit >>> 3
      bit &= 7
      bytes = await readExactly(source, offset, Math.min(131072, source.size - offset), plane)
      throwIfAborted(plane.signal)
    }
    if (bit + 6 > bytes.length * 8) throw invalidInput('Missing MAR345 packed group')
    const group = read(6)
    const count = 1 << (group & 7)
    const bits = bitWidths[group >>> 3] ?? 0
    if (count > pixels - index || bit + count * bits > bytes.length * 8)
      throw invalidInput('Invalid MAR345 packed group extent')
    for (let i = 0; i < count; i++) {
      const delta = (read(bits) << (32 - bits)) >> (32 - bits)
      const prediction =
        index <= width
          ? previous
          : Math.trunc(
              (previous +
                (history[slot] ?? 0) +
                (history[(slot + 1) % history.length] ?? 0) +
                (history[(slot + 2) % history.length] ?? 0) +
                2) /
                4,
            )
      previous = ((prediction + delta) << 16) >> 16
      history[slot] = previous
      if (++slot === history.length) slot = 0
      if (index >= rowStart && index < rowStart + plane.width)
        output.setUint32((index - rowStart) * 4, previous & 65535)
      if (++index !== (y + 1) * width) continue
      if (index === pixels) {
        const remaining = (source.size - offset) * 8 - bit
        if (remaining > 8 || read(remaining) !== 0)
          throw invalidInput('Unexpected trailing MAR345 data')
      }
      if (y >= plane.y) {
        while (high < highs.length && (highs[high] ?? 0) < rowStart + plane.width) {
          const x = (highs[high] ?? 0) - rowStart
          if (x >= 0) output.setUint32(x * 4, highs[high + 1] ?? 0)
          high += 2
        }
        yield {
          x: plane.x,
          y,
          width: plane.width,
          height: 1,
          stride: row.length,
          format: raster,
          data: row,
        }
        throwIfAborted(plane.signal)
        if (y + 1 === plane.y + plane.height) return
        rowStart += width
        row = new Uint8Array(plane.width * 4)
        output = viewOf(row)
      }
      y++
    }
  }
}

export const mar345Reader: ScientificReader = Object.freeze({
  descriptor: mar345ReaderDescriptor,
  matchesHeader: signature,
  async probe(context: Readonly<ScientificOpenContext>) {
    return { confidence: signature(await context.primary.source.read(0, 140, context)) ? 1 : 0 }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    throwIfAborted(context.signal)
    const { source, id } = context.primary
    const header = await readHeader(context)
    throwIfAborted(context.signal)
    const { width, height, pixelX, pixelY, highCount, byteOrder, distanceMm, wavelengthAngstrom } =
      header
    const metadata = { width, height, highCount, byteOrder, distanceMm, wavelengthAngstrom }
    const descriptor = normalizeScientificDatasetDescriptor({
      schemaVersion: 1,
      axes: [
        detectorAxis(
          'x',
          width,
          id,
          'MAR345 pixel length',
          'mm',
          pixelX ? String(pixelX / 1000) : undefined,
        ),
        detectorAxis(
          'y',
          height,
          id,
          'MAR345 pixel height',
          'mm',
          pixelY ? String(pixelY / 1000) : undefined,
        ),
      ],
      sampleType: raster.sampleType,
      components: [{ id: 'value', kind: 'intensity' }],
      metadata: { mar345: metadata },
      capabilities: {
        regionReads: true,
        resolutionLevels: false,
        planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
      },
    })
    return singleDatasetDocument({
      context,
      reader: mar345ReaderDescriptor,
      metadata,
      datasetId: 'image',
      datasetName: 'Detector image',
      dataset: Object.freeze({
        descriptor,
        readPlane(request: Readonly<ScientificPlaneReadRequest>) {
          return unpack(source, header, normalizeScientificPlaneReadRequest(descriptor, request))
        },
      }),
    })
  },
})
