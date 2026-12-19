import type {
  MeasurementAxis,
  MeasurementFiles,
  MeasurementInspection,
  MeasurementPointSpectrum,
  MeasurementPreview,
  MeasurementRoi,
  measurementCosts,
  PeakRatioRequest,
} from '../../../../src/analysis/measurements/index.ts'

export type MapKind = 'wdf' | 'bcf'
export const examplesByKind = {
  wdf: [
    ['wood.wdf', 'Wood · Raman map'],
    ['raman.wdf', 'Four-channel control'],
  ],
  bcf: [
    ['bcf-map.bcf', 'Complete EDS map'],
    ['partial.bcf', 'Partial map'],
    ['raw.bcf', 'Missing calibration'],
  ],
} as const
export type ExampleName = (typeof examplesByKind)[MapKind][number][0]
export type Point = { x: number; y: number }
export type Trace = { at: Point; data: MeasurementPointSpectrum }
export type MapGrid = { x: MeasurementAxis; y: MeasurementAxis }
export const intervals = ['peakA', 'backgroundA', 'peakB', 'backgroundB'] as const
export type Interval = (typeof intervals)[number]
export const windowLabels = ['Peak A', 'Background A', 'Peak B', 'Background B']
export const products = [
  'Sum A',
  'Mean background A',
  'Sum B',
  'Mean background B',
  'Corrected A',
  'Corrected B',
  'Ratio A / B',
]
export const roiFields = ['x', 'y', 'width', 'height'] as const

export type Task =
  | { action: 'open'; kind: MapKind; file: Blob }
  | { action: 'point'; at: Point }
  | { action: 'preview'; request: PeakRatioRequest }
  | { action: 'save'; request: PeakRatioRequest; embed: boolean }

export type SpectralCommand = { id: number } & (
  | Task
  | { action: 'cancel'; target: Task['action'] }
  | { action: 'close' }
)

export type Saved = {
  files: MeasurementFiles
  plan: string
  archive: Uint8Array<ArrayBuffer>
  costs: ReturnType<typeof measurementCosts>
  embedded: boolean
  planned: { reads: number | null; bytes: number | null }
  elapsed: number
}

export type SpectralReply = { id: number } & (
  | {
      action: 'open'
      inspection: MeasurementInspection
      grid?: MapGrid
      trace?: Trace
      preset?: PeakRatioRequest
      suggested?: boolean
    }
  | { action: 'point'; trace: Trace }
  | { action: 'preview'; result: MeasurementPreview; elapsed: number }
  | { action: 'save'; output: Saved }
  | { action: 'error'; task: Task['action']; message: string }
)

export const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value))

export function physical(axis: MeasurementAxis, index: number) {
  const { coordinates, unit } = axis
  return coordinates.type === 'linear' && unit
    ? `${Number((coordinates.origin + coordinates.step * index).toPrecision(10))} ${unit}`
    : null
}

export function within(point: Point, roi: MeasurementRoi) {
  return (
    point.x >= roi.x &&
    point.x < roi.x + roi.width &&
    point.y >= roi.y &&
    point.y < roi.y + roi.height
  )
}

export function readPixel(result: MeasurementPreview, at: Point, product: number) {
  const { roi } = result.request
  if (!within(at, roi)) return null
  const i = product * roi.width * roi.height + (at.y - roi.y) * roi.width + (at.x - roi.x)
  const value = result.values[i]
  return result.mask[i] && value !== undefined && Number.isFinite(value) ? value : null
}

export function rectangle(a: Point, b: Point) {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(b.x - a.x) + 1,
    height: Math.abs(b.y - a.y) + 1,
  }
}

// The reader retains storage order. Interval selection and dragging use physical
// centers, including for decreasing and irregular Raman axes.
export function extent(values: Float64Array) {
  let min = Infinity
  let max = -Infinity
  for (const v of values)
    if (Number.isFinite(v)) {
      if (v < min) min = v
      if (v > max) max = v
    }
  return { min, max }
}

export function closestCenter(values: Float64Array, target: number, direction = 0) {
  let best = target
  let distance = Infinity
  for (const center of values) {
    const delta = center - target
    if (direction && delta * direction <= 0) continue
    if (Math.abs(delta) < distance) {
      distance = Math.abs(delta)
      best = center
    }
  }
  return best
}

export function inputIssue(request: PeakRatioRequest, grid: MapGrid, coordinates: Float64Array) {
  const { x, y, width, height } = request.roi
  if (
    ![x, y, width, height].every(Number.isSafeInteger) ||
    x < 0 ||
    y < 0 ||
    width < 1 ||
    height < 1 ||
    x + width > grid.x.length ||
    y + height > grid.y.length
  )
    return `Choose a whole-pixel rectangle inside ${grid.x.length} × ${grid.y.length}.`
  if (width * height > 262144) return 'Choose at most 262,144 pixels for the map.'
  if (width > 4096 || height > 4096)
    return 'For display, keep each side within 4,096 pixels. Use the CLI for a longer strip.'
  const { min, max } = extent(coordinates)
  for (const [i, key] of intervals.entries()) {
    const { from, to } = request[key]
    const label = windowLabels[i]
    if (!Number.isFinite(from) || !Number.isFinite(to) || from > to)
      return `${label} needs two numbers in ascending order.`
    if (from < min || to > max)
      return `${label} must stay between ${min} and ${max} ${request.unit}.`
    if (!coordinates.some((center) => center >= from && center <= to))
      return `${label} contains no channel center. Move an endpoint to a data point.`
  }
  return null
}
