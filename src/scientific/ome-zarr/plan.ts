import { canonicalJson } from '../../analysis/canonical-json.ts'
import { ImageError, invalidInput } from '../../errors.ts'
import { rasterSampleBytes } from '../../raster.ts'
import {
  normalizeScientificDatasetDescriptor,
  onlyKeys,
  recordValue,
  resolveScientificAxisAtResolutionLevel,
  type ScientificAxisDescriptor,
  type ScientificComponentDescriptor,
  type ScientificDatasetDescriptor,
  supportsScientificPlaneRead,
  validateScientificDatasetDescriptor,
} from '../dataset.ts'
import { numpyDtypes } from '../native-plane.ts'
import { ngffLengthUnit } from '../ngff-units.ts'

export interface OmeZarrStackOptions {
  /** Strict (default) requires all scientific fields to fit in standard metadata. */
  readonly fidelity?: 'strict' | 'report'
  /** XY chunk dimensions, each 1 through 1024. Defaults to min(256, axis length). */
  readonly tileWidth?: number
  readonly tileHeight?: number
}

export interface OmeZarrField {
  readonly field: string
  readonly disposition: 'retained' | 'transformed' | 'sidecar-only' | 'dropped' | 'unsupported'
  readonly reason: string
}

export interface OmeZarrStackPlan {
  readonly profile: 'ngff-0.4-zarr-v2-czyx'
  readonly fidelity: 'strict' | 'report'
  readonly sampleType: 'uint8' | 'uint16' | 'int16' | 'float32'
  readonly dtype: string
  readonly shape: readonly [channels: number, depth: number, height: number, width: number]
  readonly chunks: readonly [1, 1, height: number, width: number]
  readonly scale: readonly [1, number, number, number]
  readonly translation: readonly [0, number, number, number]
  readonly spaceUnits: readonly [z: string, y: string, x: string]
  readonly reverseZ: boolean
  readonly channelAxis: string
  readonly channels: readonly { readonly label: string; readonly color: string }[]
  readonly chunkCount: number
  readonly chunkBytes: number
  readonly paddedBytes: number
  readonly digestTableBytes: number
  /** Original scientific annotations, never arbitrary reader metadata. */
  readonly source: {
    readonly axes: readonly ScientificAxisDescriptor[]
    readonly component: ScientificComponentDescriptor
    readonly noDataValue?: number | 'NaN' | '-0'
  }
}

export type OmeZarrStackPreflight =
  | {
      readonly status: 'ready'
      readonly fields: readonly OmeZarrField[]
      readonly plan: OmeZarrStackPlan
    }
  | { readonly status: 'refused'; readonly fields: readonly OmeZarrField[] }

const maxChunkCount = 65_536
const maxTileEdge = 1024

const tileEdge = (value: number | undefined, length: number): number => {
  if (value === undefined) return Math.min(256, length)
  if (!Number.isSafeInteger(value) || value < 1 || value > maxTileEdge)
    throw invalidInput('OME-Zarr tile dimensions must be integers between 1 and 1024')
  return value
}

type ReportField = (field: string, disposition: OmeZarrField['disposition'], reason: string) => void

// Each position takes a multiply and an addition. Far above their rounding
// errors, positive spacing preserves order. Near the precision limit the
// endpoints alone cannot rule out a repeated coordinate in the interior.
function coordinateError(origin: number, step: number, length: number, last: number) {
  if (!Number.isFinite(last)) return
  if (step > 4 * Number.EPSILON * Math.max(Math.abs(origin), Math.abs(last))) return 0
  let previous = origin
  let reversed = last
  let error = 0
  for (let i = 1; i < length; i++) {
    const position = origin + i * step
    if (position === previous) return
    previous = position
    if (step < 0) {
      const output = last - i * step
      if (output === reversed || !Number.isFinite(output)) return
      reversed = output
      const original = origin + (length - 1 - i) * step
      error = Math.max(error, Math.abs(output - original))
    }
  }
  return error
}

const spatialAxis = (
  axis: ScientificAxisDescriptor | undefined,
  id: 'x' | 'y' | 'z',
  report: ReportField,
) => {
  if (axis?.kind !== 'space' || axis.coordinates.type !== 'linear') {
    report(
      id,
      'unsupported',
      'A calibrated linear spatial axis is required. Index, labels and lookup values cannot supply spacing.',
    )
    return
  }
  const unit = axis.unit && ngffLengthUnit(axis.unit)
  if (!unit) {
    report(`${id}.unit`, 'unsupported', 'A supported physical length unit is required.')
    return
  }
  const { origin, step } = axis.coordinates
  if (step < 0 && id !== 'z') {
    report(
      id,
      'unsupported',
      'Descending X and Y would require flipping samples within each plane.',
    )
    return
  }
  // Bound the precision check before walking any coordinates. The profile
  // requires at least two channels and one chunk per channel and Z plane.
  if (axis.length > (maxChunkCount / 2) * (id === 'z' ? 1 : maxTileEdge)) {
    report('chunk count', 'unsupported', `Axis ${id} alone exceeds the chunk budget.`)
    return
  }
  const last = origin + (axis.length - 1) * step
  const error = coordinateError(origin, step, axis.length, last)
  if (error === undefined) {
    report(
      id,
      'unsupported',
      'The coordinate extent overflows or distinct samples collapse at this spacing.',
    )
    return
  }
  if (error > 0)
    report(
      'z.precision',
      'sidecar-only',
      `Reversing Z changes positions by up to ${error} ${unit}. The sidecar keeps the original calibration.`,
    )
  const start = step < 0 ? last : origin
  report(
    id,
    step < 0 ? 'transformed' : 'retained',
    `${step < 0 ? 'Reverse Z plane order. ' : ''}Origin ${start}, spacing ${Math.abs(step)} ${unit}.`,
  )
  report(
    `${id}.unit`,
    axis.unit === unit ? 'retained' : 'transformed',
    `${axis.unit} maps to ${unit} without rescaling.`,
  )
  if (axis.entries)
    report(`${id}.entries`, 'sidecar-only', 'NGFF space axes carry no per-position annotations.')
  return { length: axis.length, unit, step: Math.abs(step), start, reverse: step < 0 }
}

const channelList = (axis: ScientificAxisDescriptor | undefined, report: ReportField) => {
  if (!axis || axis.length < 2 || axis.length > 1024) {
    report('channels', 'unsupported', 'One channel axis with 2 through 1024 entries is required.')
    return
  }
  const { coordinates, entries } = axis
  if (
    coordinates.type === 'lookup' ||
    (coordinates.type === 'linear' && (coordinates.origin !== 0 || coordinates.step !== 1))
  ) {
    report(
      'channels',
      'unsupported',
      'Channel positions must be indices, labels or identity coordinates.',
    )
    return
  }
  let extra = axis.unit !== undefined
  let defaults = false
  const nonRgb: number[] = []
  const channels: { label: string; color: string }[] = []
  for (let i = 0; i < axis.length; i++) {
    const entry = entries?.[i]
    const name = coordinates.type === 'labels' ? coordinates.values[i] : undefined
    const label = entry?.name ?? name ?? entry?.id ?? `Channel ${i}`
    if (!label.trim()) {
      report('channels', 'unsupported', 'An empty channel label cannot identify a display channel.')
      return
    }
    extra ||=
      (entry?.id !== undefined && entry.id !== label) ||
      (name !== undefined && name !== label) ||
      entry?.unit !== undefined ||
      entry?.spectral !== undefined
    defaults ||= entry?.color === undefined || !(entry?.name ?? name ?? entry?.id)
    let rgb = entry?.color ?? 0xffffff
    if (rgb < 0 || rgb > 0xffffff) {
      nonRgb.push(i)
      rgb = 0xffffff
    }
    channels.push({ label, color: rgb.toString(16).padStart(6, '0').toUpperCase() })
  }
  report(
    'channels',
    defaults || nonRgb.length ? 'transformed' : 'retained',
    'Keep channel order, labels and RGB colors. Unspecified labels use their index and unspecified colors use white.',
  )
  if (nonRgb.length)
    report(
      'channel colors',
      'sidecar-only',
      `Use white for channel indices ${nonRgb.join(', ')}. The sidecar keeps the original values outside 24-bit RGB.`,
    )
  if (extra)
    report(
      'channel annotations',
      'sidecar-only',
      'Additional identifiers, units or spectral annotations have no separate OMERO channel field.',
    )
  return channels
}

// Check the total text before quoting it. A huge annotation cannot force an
// equally huge JSON allocation. Reader-specific metadata is never copied here.
const boundedAnnotations = (annotations: unknown): boolean => {
  let remaining = 131_072
  const bounded = (value: unknown): boolean => {
    if (typeof value === 'string') remaining -= value.length
    if (--remaining < 0) return false
    if (value && typeof value === 'object') {
      if (Array.isArray(value)) return value.every(bounded)
      for (const item of Object.values(value)) if (!bounded(item)) return false
    }
    return true
  }
  return bounded(annotations)
}

const fitsPlan = (plan: OmeZarrStackPlan): boolean => {
  if (!boundedAnnotations(plan)) return false
  try {
    canonicalJson(plan, { maxBytes: 524_288, maxValues: 65_536 })
    return true
  } catch (error) {
    if (error instanceof ImageError) return false
    throw error
  }
}

/** Report every conversion decision before reading a pixel or creating output. */
export const preflightOmeZarrStack = (
  descriptor: ScientificDatasetDescriptor,
  options: Readonly<OmeZarrStackOptions> = {},
): OmeZarrStackPreflight => {
  const result = prepareStack(descriptor, options)
  if (result.status === 'refused') return result
  return { status: result.status, fields: result.fields, plan: result.plan }
}

// Keep the checked, frozen descriptor for both passes without exposing it in
// a preflight report or validating large annotations again for every chunk.
export function prepareStack(
  descriptor: ScientificDatasetDescriptor,
  options: Readonly<OmeZarrStackOptions> = {},
) {
  onlyKeys(
    recordValue(options, 'OME-Zarr options'),
    ['fidelity', 'tileWidth', 'tileHeight'],
    'OME-Zarr options',
  )
  const { fidelity = 'strict' } = options
  if (fidelity !== 'strict' && fidelity !== 'report')
    throw invalidInput('Unknown OME-Zarr fidelity')
  const fields: OmeZarrField[] = []
  const report: ReportField = (field, disposition, reason) => {
    fields.push({ field, disposition, reason })
  }
  const refuse = () => ({ status: 'refused' as const, fields })
  validateScientificDatasetDescriptor(descriptor)
  const { metadata, ...shape } = descriptor
  if (!boundedAnnotations([shape.axes, shape.components, shape.levels])) {
    report(
      'metadata size',
      'unsupported',
      'Axis and component annotations exceed the conversion budget.',
    )
    return refuse()
  }
  const d = normalizeScientificDatasetDescriptor(shape)
  const { sampleType, noDataValue } = d
  const sourceType =
    sampleType === 'uint8' ||
    sampleType === 'uint16' ||
    sampleType === 'int16' ||
    sampleType === 'float32'
  if (!sourceType)
    report(
      'dtype',
      'unsupported',
      'Only uint8, uint16, int16 and float32 have a verified native mapping.',
    )
  else {
    report(
      'dtype',
      'retained',
      `${sampleType} maps to ${numpyDtypes[sampleType]} without quantization.`,
    )
    report(
      'endianness',
      'retained',
      sampleType === 'uint8'
        ? 'One byte per sample.'
        : 'Keep the canonical big-endian bytes supplied by the dataset.',
    )
  }
  const component = d.components[0]
  if (
    d.components.length !== 1 ||
    (component?.kind !== 'scalar' && component?.kind !== 'intensity')
  ) {
    report(
      'components',
      'unsupported',
      'Each selected position must contain one scalar or intensity.',
    )
  } else if (
    component.unit ||
    component.name ||
    component.color !== undefined ||
    component.id !== 'value' ||
    component.kind !== 'scalar'
  ) {
    report(
      'component annotations',
      'sidecar-only',
      'Component identity and annotations are separate from display channels.',
    )
  }
  if (d.levels.length !== 1)
    report(
      'resolutions',
      'unsupported',
      'Only a single full-resolution image at level zero can be represented.',
    )
  if (d.spatialReference || d.levels[0]?.spatialReference)
    report(
      'spatial reference',
      'unsupported',
      'A separate spatial reference cannot be reduced to independent scale and translation.',
    )
  if (metadata?.kind === 'label' || metadata?.['image-label'] !== undefined)
    report('labels', 'unsupported', 'Label images require a linked NGFF label hierarchy.')
  if (!d.capabilities.regionReads || !supportsScientificPlaneRead(d, ['x', 'y']))
    report('reads', 'unsupported', 'The dataset must support bounded XY rectangles.')
  if (noDataValue !== undefined)
    report(
      'noDataValue',
      'sidecar-only',
      'Keep the original samples and record the marker separately. Standard metadata carries no mask.',
    )
  report(
    'fill',
    'transformed',
    'Storage fill and edge padding are zero. A stored zero remains a valid value unless explicitly marked as missing.',
  )
  if (noDataValue === undefined)
    report(
      'missing data',
      'retained',
      'No scientific marker was supplied. Missingness is never inferred from storage fill.',
    )
  if (metadata?.omeZarrDisplay !== undefined)
    report(
      'display settings',
      'dropped',
      'Retain channel labels and colors. Original windows and rendering preferences are omitted.',
    )
  if (metadata && Object.keys(metadata).length)
    report(
      'metadata',
      'dropped',
      'Reader-specific metadata is omitted. Review it at the source before conversion.',
    )
  if (d.axes.some((axis) => axis.calibration))
    report(
      'calibration',
      'sidecar-only',
      'The sidecar records the original calibration evidence for each axis.',
    )
  else
    report(
      'calibration',
      'retained',
      'No calibration provenance supplied. No provenance will be inferred.',
    )
  if (d.axes.some((axis) => axis.name))
    report(
      'axis names',
      'sidecar-only',
      'Display names are recorded separately from the c, z, y and x axis identifiers.',
    )
  if (d.axes.length !== 4 || d.axes.filter((axis) => axis.kind === 'channel').length !== 1) {
    report(
      'axes',
      'unsupported',
      'Exactly X, Y, Z and one channel axis are required. Extra axes are never flattened.',
    )
    return refuse()
  }
  // Reject contradictory calibration instead of silently choosing one version.
  for (const axis of d.axes) {
    const resolved = resolveScientificAxisAtResolutionLevel(d, axis.id, 0)
    if (
      resolved.coordinates !== axis.coordinates &&
      canonicalJson(resolved.coordinates) !== canonicalJson(axis.coordinates)
    )
      report(axis.id, 'unsupported', 'Level zero overrides the calibration of the source axis.')
  }
  const channel = d.axes.find((axis) => axis.kind === 'channel')
  const channels = channelList(channel, report)
  const x = spatialAxis(
    d.axes.find((axis) => axis.id === 'x'),
    'x',
    report,
  )
  const y = spatialAxis(
    d.axes.find((axis) => axis.id === 'y'),
    'y',
    report,
  )
  const z = spatialAxis(
    d.axes.find((axis) => axis.id === 'z'),
    'z',
    report,
  )
  if (!x || !y || !z || !channel || !channels || !sourceType || !component) return refuse()
  const ids = d.axes.map((axis) => axis.id)
  report(
    'axis order',
    ids.join(',') === 'c,z,y,x' ? 'retained' : 'transformed',
    'Write CZYX in C order. X varies fastest.',
  )
  report(
    'coordinate transforms',
    'retained',
    'Apply physical spacing before translation. The channel transform is the identity.',
  )
  report(
    'display window',
    'transformed',
    sampleType === 'float32'
      ? 'Use a display window of 0 to 1 without clipping samples.'
      : 'Use the full integer range for display.',
  )
  const width = tileEdge(options.tileWidth, x.length)
  const height = tileEdge(options.tileHeight, y.length)
  const chunkCount =
    channels.length * z.length * Math.ceil(y.length / height) * Math.ceil(x.length / width)
  const chunkBytes = width * height * rasterSampleBytes(sampleType)
  if (!Number.isSafeInteger(chunkCount) || chunkCount > maxChunkCount)
    report(
      'chunk count',
      'unsupported',
      'At most 65536 chunks fit the bounded digest table. Increase tile dimensions or select a smaller image.',
    )
  if (
    fidelity === 'strict' &&
    fields.some((field) => field.disposition === 'dropped' || field.disposition === 'sidecar-only')
  )
    report(
      'fidelity',
      'unsupported',
      'Strict conversion requires all scientific fields in standard metadata. Review each omitted or sidecar-only field.',
    )
  if (fields.some((field) => field.disposition === 'unsupported')) return refuse()

  const plan: OmeZarrStackPlan = {
    profile: 'ngff-0.4-zarr-v2-czyx',
    fidelity,
    sampleType,
    dtype: numpyDtypes[sampleType],
    shape: [channels.length, z.length, y.length, x.length],
    chunks: [1, 1, height, width],
    scale: [1, z.step, y.step, x.step],
    translation: [0, z.start, y.start, x.start],
    spaceUnits: [z.unit, y.unit, x.unit],
    reverseZ: z.reverse,
    channelAxis: channel.id,
    channels,
    chunkCount,
    chunkBytes,
    paddedBytes: chunkBytes * chunkCount,
    digestTableBytes: chunkCount * 32,
    source: {
      axes: d.axes,
      component,
      ...(noDataValue === undefined
        ? {}
        : {
            noDataValue: Number.isNaN(noDataValue)
              ? 'NaN'
              : Object.is(noDataValue, -0)
                ? '-0'
                : noDataValue,
          }),
    },
  }
  if (!fitsPlan(plan)) {
    report(
      'metadata size',
      'unsupported',
      'The conversion plan exceeds the bounded annotation budget.',
    )
    return refuse()
  }
  return { status: 'ready' as const, fields, plan, descriptor: d }
}
