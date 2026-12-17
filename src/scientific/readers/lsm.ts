import { isTiff } from '../../codecs/tiff-signature.ts'
import { throwIfAborted } from '../../abort.ts'
import { decodeTiffLzw, reverseTiffPredictor } from '../../codecs/tiff-read.ts'
import { invalidInput } from '../../errors.ts'
import { MemorySource, readExactly } from '../../source.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificAxisDescriptor,
  type ScientificDataset,
} from '../dataset.ts'
import { firstLsmDirectory, readLsmStack } from '../formats/lsm.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { createContiguousArrayDataset } from './interchange-shared.ts'
import { indexAxis, microscopyLimits } from './microscopy-shared.ts'
import { singleDatasetDocument } from './shared.ts'

export const lsmReaderDescriptor = Object.freeze({
  id: 'purejsimage/lsm',
  version: '1.0.0',
  format: 'Zeiss LSM',
  extensions: Object.freeze(['lsm']),
  mediaTypes: Object.freeze(['image/x-zeiss-lsm']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'single', axes: 'xyzct' }),
})

type Stack = Awaited<ReturnType<typeof readLsmStack>>

const timeAxis = (
  { times, stamps, interval }: Stack,
  resourceId: string,
): ScientificAxisDescriptor => {
  const axis = indexAxis('time', times, 'time')
  const first = stamps?.[0]
  if (stamps && first !== undefined) {
    return {
      ...axis,
      unit: 's',
      coordinates: { type: 'lookup', values: stamps.map((t) => t - first) },
      calibration: {
        kind: 'derived',
        resourceId,
        locator: 'CZ_LSMINFO.OffsetTimeStamps',
        formula: 'TimeStamps[t] - TimeStamps[0]',
      },
    }
  }
  if (!Number.isFinite(interval) || interval <= 0) return axis
  return {
    ...axis,
    unit: 's',
    coordinates: { type: 'linear', origin: 0, step: interval },
    calibration: { kind: 'embedded', resourceId, locator: 'CZ_LSMINFO.TimeInterval' },
  }
}

export const lsmReader: ScientificReader = Object.freeze({
  descriptor: lsmReaderDescriptor,
  matchesHeader: isTiff,
  async probe(context: Readonly<ScientificOpenContext>) {
    return { confidence: (await firstLsmDirectory(context)) ? 1 : 0 }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    const { source, id: resourceId } = context.primary
    const stack = await readLsmStack(context)
    const { header, width, height, depth, channels, times, sampleType, entries, strips, bytes } =
      stack
    const space = (id: string, length: number, index: number): ScientificAxisDescriptor => {
      const axis = indexAxis(id, length, 'space')
      const step = header.getFloat64(40 + 8 * index, true)
      const origin = header.getFloat64(64 + 8 * index, true)
      if (!Number.isFinite(step) || step <= 0 || !Number.isFinite(origin)) return axis
      return {
        ...axis,
        unit: 'm',
        coordinates: { type: 'linear', origin, step },
        calibration: {
          kind: 'embedded',
          resourceId,
          locator: `CZ_LSMINFO.VoxelSize${id.toUpperCase()}`,
        },
      }
    }
    const metadata = {
      version: stack.version,
      scanType: stack.scan,
      fullResolutionPages: depth * times,
      thumbnailPages: stack.thumbnails,
      spectralScan: header.getUint16(90, true),
      ...(stack.stamps ? { timeStamps: stack.stamps } : {}),
    }
    const xy = [space('x', width, 0), space('y', height, 1)]
    const components = [{ id: 'value', kind: 'intensity' as const }]
    const descriptor = normalizeScientificDatasetDescriptor({
      schemaVersion: 1,
      axes: [
        ...xy,
        space('z', depth, 2),
        { ...indexAxis('channel', channels, 'channel'), ...(entries ? { entries } : {}) },
        timeAxis(stack, resourceId),
      ],
      sampleType,
      components,
      metadata,
      capabilities: {
        regionReads: true,
        resolutionLevels: false,
        planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
      },
    })
    const dataset: ScientificDataset = {
      descriptor,
      async *readPlane(request) {
        const selection = normalizeScientificPlaneReadRequest(descriptor, request)
        throwIfAborted(selection.signal)
        const index = (axis: string) =>
          selection.fixedIndices.find((i) => i.axisId === axis)?.index ?? 0
        // Each full IFD stores all channels for one Z slice. A complete Z
        // stack precedes the next time point, regardless of physical offsets.
        const page = index('time') * depth + index('z')
        const strip = strips[page * channels + index('channel')]
        if (!strip) throw invalidInput('Missing LSM channel strip')
        let pixels = source
        let dataOffset = strip.offset
        if (strip.lzw) {
          // LZW must start at the beginning of the selected channel strip.
          // Both its input and its exact expanded length were capped at open.
          const encoded = await readExactly(source, strip.offset, strip.length, selection)
          throwIfAborted(selection.signal)
          const decoded = decodeTiffLzw(encoded, stack.planeBytes)
          if (strip.predictor)
            reverseTiffPredictor(decoded, width * bytes, height, width, 1, 8 * bytes, true)
          pixels = new MemorySource(decoded)
          dataOffset = 0
        }
        const plane = createContiguousArrayDataset({
          source: pixels,
          dataOffset,
          axes: xy,
          sourceSampleType: sampleType,
          sourceLittleEndian: true,
          components,
          limits: microscopyLimits,
        })
        yield* plane.readPlane({ ...selection, fixedIndices: [] })
      },
    }
    return singleDatasetDocument({
      context,
      reader: lsmReaderDescriptor,
      metadata,
      dataset,
      datasetId: 'image-0',
      datasetName: 'Zeiss LSM',
    })
  },
})
