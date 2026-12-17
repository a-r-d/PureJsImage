import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { type RasterSampleType, rasterSampleBytes } from '../../raster.ts'
import { readExactly } from '../../source.ts'
import type { ScientificAxisDescriptor } from '../dataset.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { createContiguousArrayDataset } from './interchange-shared.ts'
import { indexAxis, microscopyLimits, viewOf } from './microscopy-shared.ts'
import { singleDatasetDocument } from './shared.ts'

export const dvReaderDescriptor = Object.freeze({
  id: 'purejsimage/dv',
  version: '1.0.0',
  format: 'DeltaVision DV',
  extensions: Object.freeze(['dv', 'r3d']),
  mediaTypes: Object.freeze(['image/x-deltavision']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'single', axes: 'xyzct' }),
})

const matchesHeader = (header: Uint8Array) => {
  if (header.length < 212) return false
  const view = viewOf(header)
  const magic = view.getUint16(96)
  // The DV variant uses the DVID instead of the MRC2014 MAP signature
  // and machine stamp. Its cell lengths are already pixel sizes in µm.
  if ((magic !== 0xc0a0 && magic !== 0xa0c0) || view.getUint32(208) === 0x4d415020) return false
  const little = magic === 0xa0c0
  return (
    view.getInt32(0, little) > 0 &&
    view.getInt32(4, little) > 0 &&
    view.getInt32(8, little) > 0 &&
    view.getInt16(180, little) > 0 &&
    view.getInt16(196, little) > 0
  )
}

const sampleType = (mode: number): RasterSampleType => {
  if (mode === 0) return 'uint8'
  if (mode === 1) return 'int16'
  if (mode === 2) return 'float32'
  if (mode === 6) return 'uint16'
  throw unsupportedOperation(`Unsupported DeltaVision mode ${mode}`)
}

const parseHeader = (bytes: Uint8Array, size: number) => {
  if (!matchesHeader(bytes)) throw invalidInput('Invalid DeltaVision header or dimensions')
  const view = viewOf(bytes)
  const little = view.getUint16(96) === 0xa0c0
  const i32 = (offset: number) => view.getInt32(offset, little)
  const i16 = (offset: number) => view.getInt16(offset, little)
  const width = i32(0)
  const height = i32(4)
  const sections = i32(8)
  const type = sampleType(i32(12))
  if (i32(64) !== 1 || i32(68) !== 2 || i32(72) !== 3)
    throw unsupportedOperation('DeltaVision requires XYZ storage axes')
  const extendedBytes = i32(92)
  const integers = i16(128)
  const reals = i16(130)
  const times = i16(180)
  const sequence = i16(182)
  const channels = i16(196)
  if (channels > 5) throw unsupportedOperation('DeltaVision supports at most five channels')
  const depth = sections / (channels * times)
  if (!Number.isInteger(depth)) throw invalidInput('Incomplete DeltaVision section grid')
  // Image sequence names list the fastest changing axis first.
  const layout = [
    { sequence: 'ZTW', z: 1, time: depth, channel: depth * times },
    { sequence: 'WZT', z: channels, time: channels * depth, channel: 1 },
    { sequence: 'ZWT', z: 1, time: depth * channels, channel: depth },
  ][sequence]
  if (!layout) throw unsupportedOperation(`Unsupported DeltaVision image sequence ${sequence}`)
  const dataOffset = 1024 + extendedBytes
  const pixels = width * height
  if (extendedBytes < 0 || extendedBytes % 4 !== 0 || integers < 0 || reals < 0)
    throw invalidInput('Invalid DeltaVision extended header lengths')
  const payload = pixels * sections * rasterSampleBytes(type)
  if (!Number.isSafeInteger(payload) || payload > size - dataOffset)
    throw invalidInput('Invalid or truncated DeltaVision pixel data')
  const spacing = [40, 44, 48].map((offset) => view.getFloat32(offset, little))
  const wavelengths = Array.from({ length: channels }, (_, i) => i16(198 + i * 2))
  return {
    little,
    width,
    height,
    sections,
    type,
    times,
    channels,
    depth,
    extendedBytes,
    integers,
    reals,
    dataOffset,
    pixels,
    spacing,
    wavelengths,
    layout,
  }
}

const readExtended = async (
  context: Readonly<ScientificOpenContext>,
  header: ReturnType<typeof parseHeader>,
) => {
  const { extendedBytes, sections, integers, reals, little } = header
  // Some files retain nominal record sizes without any extended header.
  if (!extendedBytes) return
  const stride = 4 * (integers + reals)
  const bytes = sections * stride
  if (!stride || bytes > extendedBytes)
    throw invalidInput('DeltaVision extended header does not cover every section')
  if (bytes > 16 * 1024 * 1024 || sections > 65_536)
    throw limitExceeded('DeltaVision extended records exceed 16 MiB or 65,536 sections')
  // Use the declared extended length for the pixel offset, but do not
  // interpret any alignment padding after the last section record.
  const view = viewOf(await readExactly(context.primary.source, 1024, bytes, context))
  const field = (column: number) =>
    Array.from({ length: sections }, (_, i) => {
      const value = view.getFloat32(i * stride + 4 * (integers + column), little)
      if (!Number.isFinite(value)) throw invalidInput('Invalid DeltaVision extended value')
      return value
    })
  return {
    ...(reals >= 2 ? { elapsedSeconds: field(1) } : {}),
    ...(reals >= 5 ? { stageXUm: field(2), stageYUm: field(3), stageZUm: field(4) } : {}),
    ...(reals >= 9 ? { exposureSeconds: field(8) } : {}),
    ...(reals >= 12 ? { excitationNm: field(10), emissionNm: field(11) } : {}),
  }
}

// Plane timestamps often differ across channels and Z. Only assign an axis
// coordinate when every section carrying that coordinate agrees.
const sharedCoordinates = (
  values: readonly number[] | undefined,
  length: number,
  stride: number,
) => {
  if (!values || length < 2) return
  const coordinates = values.filter((_, i) => i % stride === 0 && i < length * stride)
  if (values.some((v, i) => v !== coordinates[Math.floor(i / stride) % length])) return
  if (coordinates.every((v) => v === coordinates[0])) return
  return coordinates
}

export const dvReader: ScientificReader = Object.freeze({
  descriptor: dvReaderDescriptor,
  matchesHeader,
  async probe(context: Readonly<ScientificOpenContext>) {
    throwIfAborted(context.signal)
    const source = context.primary.source
    return {
      confidence:
        source.size >= 1024 && matchesHeader(await readExactly(source, 0, 212, context)) ? 1 : 0,
    }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    throwIfAborted(context.signal)
    const { source, id: resourceId } = context.primary
    const header = parseHeader(await readExactly(source, 0, 1024, context), source.size)
    const { width, height, depth, times, channels, layout, spacing, wavelengths, pixels } = header
    const extended = await readExtended(context, header)
    const z = sharedCoordinates(extended?.stageZUm, depth, layout.z)
    const time = sharedCoordinates(extended?.elapsedSeconds, times, layout.time)
    const evidence = (locator: string) => ({ kind: 'embedded' as const, resourceId, locator })
    const space = (
      id: string,
      length: number,
      step: number | undefined,
    ): ScientificAxisDescriptor => {
      const base = indexAxis(id, length, 'space')
      if (step === undefined || !Number.isFinite(step) || step <= 0) return base
      return {
        ...base,
        unit: 'µm',
        coordinates: { type: 'linear', origin: 0, step },
        calibration: evidence(`DV.PixelSize.${id}`),
      }
    }
    const axes: ScientificAxisDescriptor[] = [
      space('x', width, spacing[0]),
      space('y', height, spacing[1]),
      z
        ? {
            ...indexAxis('z', depth, 'space'),
            unit: 'µm',
            coordinates: { type: 'lookup', values: z },
            calibration: evidence('DV.Extended.StageZ'),
          }
        : space('z', depth, spacing[2]),
      {
        ...indexAxis('channel', channels, 'channel'),
        entries: wavelengths.map((nm, i) =>
          nm > 0
            ? { name: `${nm} nm`, spectral: { center: nm, unit: 'nm' } }
            : { name: `Channel ${i + 1}` },
        ),
      },
      time
        ? {
            ...indexAxis('time', times, 'time'),
            unit: 's',
            coordinates: { type: 'lookup', values: time },
            calibration: evidence('DV.Extended.ElapsedTime'),
          }
        : indexAxis('time', times, 'time'),
    ]
    const metadata = {
      byteOrder: header.little ? 'little-endian' : 'big-endian',
      imageSequence: layout.sequence,
      sections: header.sections,
      sectionStrides: { z: layout.z, channel: layout.channel, time: layout.time },
      wavelengths,
      extendedBytes: header.extendedBytes,
    }
    const dataset = createContiguousArrayDataset({
      source,
      dataOffset: header.dataOffset,
      sourceSampleType: header.type,
      sourceLittleEndian: header.little,
      axes,
      axisStrides: [1, width, pixels * layout.z, pixels * layout.channel, pixels * layout.time],
      components: [{ id: 'value', kind: 'intensity' }],
      metadata: extended ? { ...metadata, extended } : metadata,
      limits: microscopyLimits,
    })
    return singleDatasetDocument({
      context,
      reader: dvReaderDescriptor,
      datasetId: 'image-0',
      datasetName: 'DeltaVision',
      metadata,
      dataset,
    })
  },
})
