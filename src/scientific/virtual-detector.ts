import { throwIfAborted } from '../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../errors.ts'
import {
  type NormalizedScientificPlaneReadRequest,
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificDataset,
} from './dataset.ts'
import { getScientificDatasetIdentity, identifyScientificDataset } from './reader.ts'
import { readRasterSample, validateRasterBlock } from './samples.ts'

export interface VirtualDetectorOptions {
  readonly detectorAxes: readonly [horizontal: string, vertical: string]
  readonly scanAxes: readonly [horizontal: string, vertical: string]
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly reduction: 'sum' | 'mean'
}

const format = Object.freeze({ sampleType: 'float64', channels: 1, planar: false })

// Each input plane may arrive in arbitrary tiles. Require exact coverage so a
// repeated or dropped tile never produces an apparently valid intensity.
const intensity = async (
  source: ScientificDataset,
  request: NormalizedScientificPlaneReadRequest,
  covered: Uint8Array,
  reduction: VirtualDetectorOptions['reduction'],
) => {
  const { x, y, width, height, signal } = request
  const { sampleType, noDataValue, spatialReference } = source.descriptor
  const missing = source.descriptor.levels[0]?.spatialReference?.noData ?? spatialReference?.noData
  const sentinel = Number(missing?.kind === 'scalar' ? missing.value : missing?.values[0])
  covered.fill(0)
  let seen = 0
  let valid = 0
  let sum = 0
  let correction = 0
  for await (const block of source.readPlane(request)) {
    try {
      throwIfAborted(signal)
      const { bytesPerSample } = validateRasterBlock(block)
      const left = block.x - x
      const top = block.y - y
      if (
        block.format.channels !== 1 ||
        block.format.sampleType !== sampleType ||
        !Number.isSafeInteger(block.x) ||
        !Number.isSafeInteger(block.y) ||
        left < 0 ||
        top < 0 ||
        left + block.width > width ||
        top + block.height > height
      )
        throw invalidInput('Source block does not match the virtual detector selection')
      const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.length)
      for (let j = 0; j < block.height; j++) {
        let target = (top + j) * width + left
        let pos = j * block.stride
        for (let i = 0; i < block.width; i++, target++, pos += bytesPerSample) {
          if (covered[target]) throw invalidInput('Overlapping virtual detector samples')
          covered[target] = 1
          seen++
          const value = readRasterSample(block.data, view, pos, sampleType)
          if (!Number.isFinite(value) || value === noDataValue || value === sentinel) continue
          // Compensated addition retains small contributions between large
          // positive and negative background-corrected detector readings.
          const next = sum + value
          correction += Math.abs(sum) >= Math.abs(value) ? sum - next + value : value - next + sum
          sum = next
          valid++
        }
      }
    } finally {
      block.release?.()
    }
  }
  throwIfAborted(signal)
  if (seen !== covered.length) throw invalidInput('Incomplete virtual detector sample coverage')
  if (!valid) return Number.NaN
  const total = sum + correction
  if (!Number.isFinite(total)) throw invalidInput('Virtual detector sum exceeds float64 range')
  return reduction === 'mean' ? total / valid : total
}

/**
 * Form one scan map from a half-open rectangle in detector pixel coordinates.
 * Exclude non-finite and declared missing values. Empty selections yield NaN.
 * Source axes outside the two pairs must be singletons.
 */
export const reduceVirtualDetector = (
  source: ScientificDataset,
  options: Readonly<VirtualDetectorOptions>,
): ScientificDataset => {
  const { axes, components, capabilities } = source.descriptor
  const component = components[0]
  if (components.length !== 1 || !component || !capabilities.regionReads)
    throw unsupportedOperation('Virtual detector requires single-component region reads')
  const { detectorAxes, scanAxes, x, y, width, height, reduction } = options
  if (reduction !== 'sum' && reduction !== 'mean')
    throw invalidInput('Choose a virtual detector sum or mean')
  if (
    !Array.isArray(detectorAxes) ||
    !Array.isArray(scanAxes) ||
    detectorAxes.length !== 2 ||
    scanAxes.length !== 2 ||
    new Set([...detectorAxes, ...scanAxes]).size !== 4
  )
    throw invalidInput('Virtual detector requires four distinct axis ids')
  const horizontal = axes.find((a) => a.id === scanAxes[0])
  const vertical = axes.find((a) => a.id === scanAxes[1])
  if (!horizontal || !vertical) throw invalidInput('Unknown virtual detector scan axis')
  if (![x, y, width, height].every(Number.isSafeInteger))
    throw invalidInput('Virtual detector rectangle requires integer coordinates and dimensions')
  // The standard normalizer checks axis support, bounds and any remaining
  // non-singleton axes. It also supplies fixed indices for singleton axes.
  const detector = normalizeScientificPlaneReadRequest(source.descriptor, {
    displayAxes: detectorAxes,
    fixedIndices: [
      { axisId: horizontal.id, index: 0 },
      { axisId: vertical.id, index: 0 },
    ],
    x,
    y,
    width,
    height,
  })
  const area = width * height
  if (area > 16_777_216) throw limitExceeded('Virtual detector exceeds 16,777,216 pixels')
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: [horizontal, vertical],
    sampleType: 'float64',
    components: [
      {
        id: 'intensity',
        kind: 'scalar',
        name: 'Detector intensity',
        ...(component.unit === undefined ? {} : { unit: component.unit }),
      },
    ],
    noDataValue: Number.NaN,
    metadata: {
      virtualDetector: {
        detectorAxes: detector.displayAxes,
        scanAxes: [horizontal.id, vertical.id],
        x,
        y,
        width,
        height,
        reduction,
      },
    },
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'ordered-axis-pairs', pairs: [[horizontal.id, vertical.id]] },
    },
  })
  const result: ScientificDataset = {
    descriptor,
    async *readPlane(request) {
      const selected = normalizeScientificPlaneReadRequest(descriptor, request)
      const { signal } = selected
      throwIfAborted(signal)
      const covered = new Uint8Array(area)
      for (let row = selected.y; row < selected.y + selected.height; row++) {
        for (let col = selected.x; col < selected.x + selected.width; ) {
          const count = Math.min(256, selected.x + selected.width - col)
          const data = new Uint8Array(count * 8)
          const view = new DataView(data.buffer)
          for (let i = 0; i < count; i++) {
            throwIfAborted(signal)
            const fixedIndices = detector.fixedIndices.map(({ axisId }) => ({
              axisId,
              index: axisId === horizontal.id ? col + i : axisId === vertical.id ? row : 0,
            }))
            const value = await intensity(
              source,
              { ...detector, fixedIndices, ...(signal ? { signal } : {}) },
              covered,
              reduction,
            )
            view.setFloat64(i * 8, value)
          }
          yield { x: col, y: row, width: count, height: 1, stride: data.length, format, data }
          col += count
        }
      }
    },
  }
  const parent = getScientificDatasetIdentity(source)
  if (!parent) return Object.freeze(result)
  const identity = Object.freeze({
    ...parent,
    reader: Object.freeze({ id: 'purejsimage/virtual-detector', version: '1.0.0' }),
    datasetId: JSON.stringify([
      parent.reader.id,
      parent.reader.version,
      parent.datasetId,
      descriptor.metadata,
    ]),
  })
  return identifyScientificDataset(Object.freeze(result), identity)
}
