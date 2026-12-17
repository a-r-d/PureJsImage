import { throwIfAborted } from '../../abort.ts'
import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { type ImageSource, readExactly } from '../../source.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificAxisDescriptor,
  type ScientificDataset,
  type ScientificPlaneReadRequest,
} from '../dataset.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { createContiguousArrayDataset } from './interchange-shared.ts'
import { microscopyLimits, viewOf } from './microscopy-shared.ts'
import { arrayDocument } from './shared.ts'

export const metroproReaderDescriptor = Object.freeze({
  id: 'purejsimage/metropro',
  version: '1.0.0',
  format: 'Zygo MetroPro DAT',
  extensions: Object.freeze(['dat']),
  mediaTypes: Object.freeze(['application/x-zygo-metropro']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'multiple', axes: 'xy' }),
})

const headerBytes = 834
const noPhase = 0x7ffffff8
const matchesHeader = (bytes: Uint8Array) =>
  bytes.length >= 10 &&
  viewOf(bytes).getUint32(0) === 0x881b036f &&
  viewOf(bytes).getUint16(4) === 1 &&
  viewOf(bytes).getUint32(6) === headerBytes

const rectangle = (view: DataView, position: number) => {
  const x = view.getInt16(position)
  const y = view.getInt16(position + 2)
  const width = view.getUint16(position + 4)
  const height = view.getUint16(position + 6)
  if (
    !width ||
    !height ||
    x < 0 ||
    y < 0 ||
    x + width > view.getUint16(234) ||
    y + height > view.getUint16(236)
  )
    throw invalidInput('Invalid MetroPro camera rectangle')
  return { x, y, width, height }
}

const geometry = async (context: ScientificOpenContext) => {
  const { source } = context.primary
  const bytes = await readExactly(source, 0, headerBytes, context)
  if (!matchesHeader(bytes)) throw unsupportedOperation('Expected a MetroPro format 1 DAT file')
  const header = viewOf(bytes)
  if (header.getUint16(56) !== 1)
    throw unsupportedOperation('MetroPro requires a single intensity bucket')
  if (header.getUint16(218) !== 1 || header.getUint16(232) !== 0)
    throw unsupportedOperation('MetroPro requires phase resolution 1 with sign flag 0')
  const intensity = rectangle(header, 48)
  const phase = rectangle(header, 64)
  const intensityBytes = header.getUint32(60)
  const phaseBytes = header.getUint32(72)
  if (
    intensityBytes !== intensity.width * intensity.height * 2 ||
    phaseBytes !== phase.width * phase.height * 4 ||
    headerBytes + intensityBytes + phaseBytes !== source.size
  )
    throw invalidInput('Inconsistent MetroPro intensity or phase extent')
  const interferometricScale = header.getFloat32(164)
  const wavelength = header.getFloat32(168)
  const obliquity = header.getFloat32(176)
  const pitch = header.getFloat32(184)
  if (
    ![interferometricScale, wavelength, obliquity, pitch].every((n) => Number.isFinite(n) && n > 0)
  )
    throw invalidInput('Invalid MetroPro calibration')
  const countsPerFringe = 32768
  const metersPerCount = (interferometricScale * wavelength * obliquity) / countsPerFringe
  return {
    intensity,
    phase,
    phaseOffset: headerBytes + intensityBytes,
    interferometricScale,
    wavelength,
    obliquity,
    pitch,
    countsPerFringe,
    metersPerCount,
    invalidPhaseFrom: noPhase,
  }
}
type Geometry = Awaited<ReturnType<typeof geometry>>

const axis = (
  id: 'x' | 'y',
  region: Geometry['phase'],
  pitch: number,
  resourceId: string,
): ScientificAxisDescriptor => ({
  id,
  kind: 'space',
  unit: 'm',
  length: id === 'x' ? region.width : region.height,
  coordinates: { type: 'linear', origin: region[id] * pitch, step: pitch },
  calibration: {
    kind: 'derived',
    resourceId,
    locator: 'MetroPro camera origin and lateral resolution',
    formula: '(pixelOffset + index) * lateralResolution',
  },
})

// Convert and mask in one pass, before the reserved phase codes can turn
// into plausible-looking heights. Read full-width strips or exact crop rows.
const heights = (
  source: ImageSource,
  phase: ScientificDataset,
  info: Geometry,
): ScientificDataset => {
  const descriptor = normalizeScientificDatasetDescriptor({
    ...phase.descriptor,
    sampleType: 'float64',
    noDataValue: Number.NaN,
    components: [{ id: 'height', kind: 'scalar', unit: 'm' }],
    metadata: { metropro: { ...info, quantity: 'height' } },
  })
  return Object.freeze({
    descriptor,
    async *readPlane(request: Readonly<ScientificPlaneReadRequest>) {
      const { x, y, width, height, signal } = normalizeScientificPlaneReadRequest(
        descriptor,
        request,
      )
      const options = signal === undefined ? {} : { signal }
      const stride = width * 8
      const format = Object.freeze({ sampleType: 'float64', channels: 1, planar: false })
      const rowPixels = info.phase.width
      let reusable: Uint8Array | undefined
      for (let row = 0; row < height; row += microscopyLimits.rowsPerBlock) {
        throwIfAborted(signal)
        const rows = Math.min(height - row, microscopyLimits.rowsPerBlock)
        const length = stride * rows
        const data: Uint8Array = reusable?.length === length ? reusable : new Uint8Array(length)
        const output = viewOf(data)
        const group = width === rowPixels ? rows : 1
        for (let i = 0; i < rows; i += group) {
          const offset = info.phaseOffset + ((y + row + i) * rowPixels + x) * 4
          const count = width * group
          const raw = viewOf(await readExactly(source, offset, count * 4, options))
          for (let n = 0; n < count; n++) {
            const sample = raw.getInt32(n * 4)
            output.setFloat64(
              i * stride + n * 8,
              sample >= noPhase ? Number.NaN : sample * info.metersPerCount,
            )
          }
        }
        let released = false
        yield {
          x,
          y: y + row,
          width,
          height: rows,
          stride,
          data,
          format,
          release: () => {
            released = true
          },
        }
        reusable = released ? data : undefined
      }
    },
  })
}

export const metroproReader: ScientificReader = Object.freeze({
  descriptor: metroproReaderDescriptor,
  matchesHeader,
  async probe(context: Readonly<ScientificOpenContext>) {
    const bytes = await context.primary.source.read(0, 10, context)
    return { confidence: matchesHeader(bytes) ? 1 : 0 }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    const { source, id } = context.primary
    const info = await geometry(context)
    const axes = (region: Geometry['phase']) => [
      axis('x', region, info.pitch, id),
      axis('y', region, info.pitch, id),
    ]
    const intensity = createContiguousArrayDataset({
      source,
      dataOffset: headerBytes,
      sourceSampleType: 'uint16',
      sourceLittleEndian: false,
      axes: axes(info.intensity),
      components: [{ id: 'intensity', kind: 'intensity', unit: 'counts' }],
      metadata: { metropro: { ...info, quantity: 'intensity' } },
      limits: microscopyLimits,
    })
    const phase = createContiguousArrayDataset({
      source,
      dataOffset: info.phaseOffset,
      sourceSampleType: 'int32',
      sourceLittleEndian: false,
      noDataValue: noPhase,
      axes: axes(info.phase),
      components: [{ id: 'phase', kind: 'scalar', unit: 'counts' }],
      metadata: { metropro: { ...info, quantity: 'phase' } },
      limits: microscopyLimits,
    })
    return arrayDocument(
      context,
      metroproReaderDescriptor,
      [
        { id: 'height', name: 'Height', dataset: heights(source, phase, info) },
        { id: 'intensity', name: 'Intensity', dataset: intensity },
        { id: 'phase', name: 'Phase counts', dataset: phase },
      ],
      info,
    )
  },
})
