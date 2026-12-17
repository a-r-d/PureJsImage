import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { readExactly } from '../../source.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificDataset,
} from '../dataset.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { createContiguousArrayDataset } from './interchange-shared.ts'
import { indexAxis, microscopyLimits, uint64, viewOf } from './microscopy-shared.ts'
import { resourceHasHint, singleDatasetDocument } from './shared.ts'

export const ebspReaderDescriptor = Object.freeze({
  id: 'purejsimage/ebsp',
  version: '1.0.0',
  format: 'Oxford EBSP',
  extensions: Object.freeze(['ebsp']),
  mediaTypes: Object.freeze(['application/x-oxford-ebsp']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'single', axes: 'ranked' }),
})

const v2 = (bytes: Uint8Array) => bytes.length >= 8 && viewOf(bytes).getBigInt64(0, true) === -2n

// Version 2 has no count. The lowest nonzero file offset terminates the table.
// Entries can be missing or stored in a different order from acquisition.
const indexPatterns = async (context: Readonly<ScientificOpenContext>) => {
  const { source } = context.primary
  if (!v2(await readExactly(source, 0, 8, context)))
    throw unsupportedOperation('Expected Oxford EBSP version 2')
  const offsets: number[] = []
  const missingPatterns: number[] = []
  let first = source.size
  let cursor = 8
  while (cursor < first) {
    throwIfAborted(context.signal)
    if (offsets.length >= 65536) throw limitExceeded('EBSP exceeds 65536 pattern slots')
    const size = Math.min(4096, first - cursor)
    const table = viewOf(await readExactly(source, cursor, size, context))
    for (let i = 0; i < size && cursor < first; i += 8) {
      if (i + 8 > size) throw invalidInput('Incomplete EBSP offset table')
      const offset = uint64(table, i)
      cursor += 8
      if (offset === 0) missingPatterns.push(offsets.length)
      else {
        if (offset < cursor || offset > source.size - 16)
          throw invalidInput('EBSP offset outside record area')
        first = Math.min(first, offset)
      }
      offsets.push(offset)
    }
  }
  const count = offsets.length - missingPatterns.length
  if (!count || cursor !== first) throw invalidInput('Invalid EBSP offset table')

  const header = viewOf(await readExactly(source, first, 16, context))
  if (header.getInt32(0, true) !== 0)
    throw unsupportedOperation('Compressed EBSP patterns are unsupported')
  const height = header.getInt32(4, true)
  const width = header.getInt32(8, true)
  const bytes = header.getInt32(12, true)
  if (width < 1 || height < 1 || (bytes !== width * height && bytes !== 2 * width * height))
    throw invalidInput('Invalid EBSP dimensions or pattern byte count')
  const sampleType: 'uint8' | 'uint16' = bytes === width * height ? 'uint8' : 'uint16'
  // Each stored record has a 16-byte header and an 18-byte X/Y position footer.
  const stride = 16 + bytes + 18
  if (source.size - first !== count * stride)
    throw invalidInput('Expected contiguous EBSP records with beam positions')
  const slotByRecord = new Int32Array(count).fill(-1)
  for (const [slot, offset] of offsets.entries()) {
    if (offset === 0) continue
    const record = (offset - first) / stride
    if (!Number.isInteger(record) || slotByRecord[record] !== -1)
      throw invalidInput('Duplicate or misaligned EBSP pattern offset')
    slotByRecord[record] = slot
  }

  const beamX = new Array<number | null>(offsets.length).fill(null)
  const beamY = new Array<number | null>(offsets.length).fill(null)
  for (const [record, slot] of slotByRecord.entries()) {
    throwIfAborted(context.signal)
    // Read the footer and subsequent header together, skipping the pattern itself.
    const last = record === count - 1
    const start = first + (record + 1) * stride - 18
    const boundary = viewOf(await readExactly(source, start, last ? 18 : 34, context))
    const x = boundary.getFloat64(1, true)
    const y = boundary.getFloat64(10, true)
    if (
      boundary.getUint8(0) !== 1 ||
      boundary.getUint8(9) !== 1 ||
      !Number.isFinite(x) ||
      !Number.isFinite(y)
    )
      throw invalidInput('Invalid EBSP beam position')
    beamX[slot] = x
    beamY[slot] = y
    if (
      !last &&
      (boundary.getInt32(18, true) !== 0 ||
        boundary.getInt32(22, true) !== height ||
        boundary.getInt32(26, true) !== width ||
        boundary.getInt32(30, true) !== bytes)
    )
      throw invalidInput('Inconsistent EBSP record header')
  }
  return {
    offsets,
    width,
    height,
    sampleType,
    metadata: { version: 2, missingPatterns, beamX, beamY },
  }
}

export const ebspReader: ScientificReader = Object.freeze({
  descriptor: ebspReaderDescriptor,
  matchesHeader: v2,
  async probe(context: Readonly<ScientificOpenContext>) {
    const { extensions, mediaTypes } = ebspReaderDescriptor
    if (!resourceHasHint(context.primary, extensions, mediaTypes)) return { confidence: 0 }
    return { confidence: v2(await context.primary.source.read(0, 8, context)) ? 0.98 : 0 }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    const { offsets, width, height, sampleType, metadata } = await indexPatterns(context)
    const axes = [indexAxis('patternX', width), indexAxis('patternY', height)]
    const descriptor = normalizeScientificDatasetDescriptor({
      schemaVersion: 1,
      axes: [...axes, indexAxis('pattern', offsets.length)],
      sampleType,
      components: [{ id: 'value', kind: 'intensity' }],
      metadata: { ebsp: metadata },
      capabilities: {
        regionReads: true,
        resolutionLevels: false,
        planeReads: { kind: 'ordered-axis-pairs', pairs: [['patternX', 'patternY']] },
      },
    })
    const dataset: ScientificDataset = {
      descriptor,
      async *readPlane(request) {
        const selected = normalizeScientificPlaneReadRequest(descriptor, request)
        const slot = selected.fixedIndices[0]?.index
        if (slot === undefined) throw invalidInput('Missing EBSP pattern selection')
        const offset = offsets[slot]
        if (!offset) throw invalidInput(`Missing EBSP pattern ${slot}`)
        const plane = createContiguousArrayDataset({
          source: context.primary.source,
          dataOffset: offset + 16,
          sourceSampleType: descriptor.sampleType,
          sourceLittleEndian: true,
          axes,
          components: descriptor.components,
          limits: microscopyLimits,
        })
        yield* plane.readPlane({ ...selected, fixedIndices: [] })
      },
    }
    return singleDatasetDocument({
      context,
      reader: ebspReaderDescriptor,
      metadata: { version: 2 },
      datasetId: 'patterns',
      datasetName: 'EBSD patterns',
      dataset,
    })
  },
})
