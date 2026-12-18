import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import type { RasterSampleType } from '../../raster.ts'
import { MemorySource, readExactly } from '../../source.ts'
import type { ScientificAxisDescriptor, ScientificComponentDescriptor } from '../dataset.ts'
import type { ScientificReader, ScientificReaderDescriptor } from '../reader.ts'
import { createContiguousArrayDataset } from './interchange-shared.ts'
import { microscopyLimits } from './microscopy-shared.ts'
import { singleDatasetDocument } from './shared.ts'

// Small, single-resource instruments with one dense array. Each parser checks
// its format's own geometry, byte order and payload before returning a view.
export interface InstrumentArray {
  readonly axes: readonly ScientificAxisDescriptor[]
  readonly data: ArrayBufferView
  readonly type: RasterSampleType
  readonly id?: string
  readonly components?: readonly ScientificComponentDescriptor[]
  readonly littleEndian?: boolean
  readonly strides?: readonly number[]
  readonly offset?: number
  readonly scale?: number
  readonly noDataValue?: number
}

export function sampleCount(...shape: number[]): number {
  let count = 1
  for (const n of shape) {
    if (!Number.isSafeInteger(n) || n < 1) throw invalidInput('Invalid instrument array dimension')
    count *= n
    if (count > 8388608) throw limitExceeded('Instrument array exceeds 8,388,608 samples')
  }
  return count
}

export function instrument(
  id: string,
  format: string,
  extensions: readonly string[],
): ScientificReaderDescriptor {
  return Object.freeze({
    id: `purejsimage/${id}`,
    version: '1.0.0',
    format,
    extensions: Object.freeze(extensions),
    mediaTypes: Object.freeze([`application/x-${id}`]),
    capabilities: Object.freeze({ resources: 'single', datasets: 'single' }),
  })
}
const hostLittleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1

export function arrayReader(
  descriptor: ScientificReaderDescriptor,
  matchesHeader: (bytes: Uint8Array) => boolean,
  parse: (bytes: Uint8Array, signal?: AbortSignal) => InstrumentArray | Promise<InstrumentArray>,
  requireHint = false,
): ScientificReader {
  const reader: ScientificReader = {
    descriptor,
    matchesHeader,
    async probe(context) {
      if (
        requireHint &&
        !descriptor.extensions.some((ext) =>
          context.primary.name?.toLowerCase().endsWith(`.${ext}`),
        )
      )
        return { confidence: 0 }
      const source = context.primary.source
      const prefix = await readExactly(source, 0, Math.min(source.size, 512), context)
      return { confidence: matchesHeader(prefix) ? 0.98 : 0 }
    },
    async open(context) {
      const source = context.primary.source
      if (source.size > 32 * 1024 * 1024) throw limitExceeded(`${descriptor.format} exceeds 32 MiB`)
      const bytes = await readExactly(source, 0, source.size, context)
      if (!matchesHeader(bytes.subarray(0, 512)))
        throw unsupportedOperation(`Expected ${descriptor.format}`)
      const result = await parse(bytes, context.signal)
      throwIfAborted(context.signal)
      const { axes, data, type, components = [{ id: 'value', kind: 'intensity' }] } = result
      sampleCount(...axes.map((axis) => axis.length))
      const pairs: [string, string][] = []
      for (const a of axes) for (const b of axes) if (a !== b) pairs.push([a.id, b.id])
      const dataset = createContiguousArrayDataset({
        source: new MemorySource(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)),
        dataOffset: result.offset ?? 0,
        sourceSampleType: type,
        sourceLittleEndian: result.littleEndian ?? hostLittleEndian,
        axes,
        components,
        planePairs: pairs,
        spectralSeries: axes[0]?.kind === 'spectral',
        ...(result.scale === undefined ? {} : { transform: { scale: result.scale, offset: 0 } }),
        ...(result.strides ? { axisStrides: result.strides } : {}),
        ...(result.noDataValue === undefined ? {} : { noDataValue: result.noDataValue }),
        limits: microscopyLimits,
      })
      return singleDatasetDocument({
        context,
        reader: descriptor,
        metadata: {},
        dataset,
        datasetId: result.id ?? 'image',
        datasetName: descriptor.format,
      })
    },
  }
  return Object.freeze(reader)
}
