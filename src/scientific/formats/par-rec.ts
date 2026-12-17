import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import type { ScientificAxisDescriptor } from '../dataset.ts'
import { rasGeometry, type VolumeShape } from './brain-volume.ts'

export const parHeaderLimit = 8 * 1024 * 1024
const rowLimit = 32768
const versionPattern = /Research image export tool\s+V(\d+(?:\.\d+)?)/iu

export const isParHeader = (text: string) =>
  /^\s*#\s*=+\s*DATA DESCRIPTION FILE\b/iu.test(text) && versionPattern.test(text)

const numberAt = (tokens: readonly string[], column: number) => {
  const token = tokens[column]
  if (
    !token ||
    !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?$/u.test(token) ||
    !Number.isFinite(Number(token))
  )
    throw invalidInput('Invalid PAR numeric field')
  return Number(token)
}
const positive = (value: number, upper = Number.MAX_SAFE_INTEGER) => {
  if (!Number.isSafeInteger(value) || value < 1 || value > upper)
    throw invalidInput('Invalid PAR dimension or image index')
  return value
}
const vector = (tokens: readonly string[], column = 0): VolumeShape => [
  numberAt(tokens, column),
  numberAt(tokens, column + 1),
  numberAt(tokens, column + 2),
]

const parseTable = (text: string) => {
  if (!isParHeader(text)) throw invalidInput('Invalid Philips PAR header')
  const version = text.match(versionPattern)?.[1]
  const columns =
    version === '4' || version === '4.0' ? 41 : version === '4.1' ? 48 : version === '4.2' ? 49 : 0
  if (!version || !columns)
    throw unsupportedOperation('Only Philips PAR V4, V4.1 and V4.2 are supported')
  const fields = new Map<string, string[]>()
  const rows: string[] = []
  let images = false
  for (const match of text.matchAll(/[^\r\n]+/gu)) {
    const line = match[0].trim()
    if (line.length > 8192) throw limitExceeded('PAR line exceeds 8192 characters')
    if (!line) continue
    if (line.startsWith('#')) {
      if (/^#\s*=+\s*IMAGE INFORMATION\s*=/iu.test(line)) images = true
      continue
    }
    if (!images) {
      const colon = line.indexOf(':')
      if (!line.startsWith('.') || colon < 2) throw invalidInput('Invalid PAR general information')
      const key = line.slice(1, colon).replaceAll(/\s/gu, '').toLowerCase()
      if (fields.has(key)) throw invalidInput('Duplicate PAR general field')
      if (fields.size === 512) throw limitExceeded('Too many PAR fields')
      fields.set(
        key,
        line
          .slice(colon + 1)
          .trim()
          .split(/\s+/u),
      )
      continue
    }
    if (rows.length === rowLimit) throw limitExceeded('Too many PAR image rows')
    rows.push(line)
  }
  const field = (key: string, count = 1) => {
    const tokens = fields.get(key)
    if (tokens?.length !== count) throw invalidInput(`Missing or invalid PAR field ${key}`)
    return tokens
  }
  const dimension = (name: string) => positive(numberAt(field(`max.numberof${name}`), 0))
  const depth = dimension('slices/locations'),
    echoes = dimension('echoes'),
    dynamics = dimension('dynamics')
  if (dimension('cardiacphases') !== 1) throw unsupportedOperation('Multiple PAR cardiac phases')
  if (depth * echoes * dynamics !== rows.length)
    throw invalidInput('Incomplete or ambiguous PAR image grid')
  const angles = vector(field('angulationmidslice(ap,fh,rl)[degr]', 3))
  const center = vector(field('offcentremidslice(ap,fh,rl)[mm]', 3))
  const repetitionTimeMs = fields.has('repetitiontime[ms]')
    ? numberAt(field('repetitiontime[ms]'), 0)
    : null
  return { version, columns, rows, depth, echoes, dynamics, angles, center, repetitionTimeMs }
}

// PAR stores AP,FH,RL coordinates. Convert the unrotated voxel basis to
// RAS, rotate about FH, AP then RL, and anchor the grid at its midslice.
const imageGeometry = (
  row: readonly string[],
  shape: VolumeShape,
  angles: VolumeShape,
  center: VolumeShape,
  resourceId: string,
) => {
  const dx = numberAt(row, 28),
    dy = numberAt(row, 29),
    thickness = numberAt(row, 22),
    gap = numberAt(row, 23),
    dz = thickness + gap
  const orientation = numberAt(row, 25)
  if (dx <= 0 || dy <= 0 || thickness <= 0 || dz <= 0)
    throw invalidInput('Invalid PAR voxel spacing')
  const [ap, fh, rl] = angles
  const x = (-rl * Math.PI) / 180,
    y = (-ap * Math.PI) / 180,
    z = (fh * Math.PI) / 180
  const rotate = (a: number, b: number, c: number): VolumeShape => {
    const u = Math.cos(z) * a - Math.sin(z) * b,
      v = Math.sin(z) * a + Math.cos(z) * b
    const w = -Math.sin(y) * u + Math.cos(y) * c
    return [
      Math.cos(y) * u + Math.sin(y) * c,
      Math.cos(x) * v - Math.sin(x) * w,
      Math.sin(x) * v + Math.cos(x) * w,
    ]
  }
  const basis =
    orientation === 1
      ? [rotate(-dx, 0, 0), rotate(0, -dy, 0), rotate(0, 0, dz)]
      : orientation === 2
        ? [rotate(0, -dx, 0), rotate(0, 0, -dy), rotate(dz, 0, 0)]
        : orientation === 3
          ? [rotate(-dx, 0, 0), rotate(0, 0, -dy), rotate(0, -dz, 0)]
          : []
  const [a, b, c] = basis
  if (!a || !b || !c) throw unsupportedOperation('Unknown PAR slice orientation')
  const [width, height, depth] = shape
  const ras = [-center[2], -center[0], center[1]]
  const matrix = ras.flatMap((mid, i) => {
    const u = a[i] ?? 0,
      v = b[i] ?? 0,
      w = c[i] ?? 0
    return [u, v, w, mid - (u * (width - 1) + v * (height - 1) + w * (depth - 1)) / 2]
  })
  matrix.push(0, 0, 0, 1)
  const { axes, affine } = rasGeometry(shape, matrix, resourceId, 'PAR midslice geometry')
  return { axes, affine, orientation, thickness, gap, sliceStep: [-c[1], c[2], -c[0]] }
}

const timingAxis = (
  id: 'echo' | 'dynamic',
  times: number[],
  resourceId: string,
): ScientificAxisDescriptor => {
  const length = times.length
  if (new Set(times).size !== length)
    return { id, length, kind: 'index', coordinates: { type: 'index' } }
  const echo = id === 'echo'
  return {
    id,
    length,
    kind: 'time',
    unit: echo ? 'ms' : 's',
    coordinates: { type: 'lookup', values: times },
    calibration: {
      kind: 'embedded',
      resourceId,
      locator: echo ? 'echo_time' : 'dyn_scan_begin_time',
    },
  }
}

type ImageRow = {
  slice: number
  echo: number
  dynamic: number
  recIndex: number
  rescaleIntercept: number
  rescaleSlope: number
  scaleSlope: number
}

export const parsePar = (bytes: Uint8Array, resourceId: string) => {
  const { version, columns, rows, depth, echoes, dynamics, angles, center, repetitionTimeMs } =
    parseTable(new TextDecoder().decode(bytes))
  const first = rows[0]?.split(/\s+/u)
  if (!first) throw invalidInput('Missing PAR image rows')
  const width = positive(numberAt(first, 9)),
    height = positive(numberAt(first, 10))
  const bits = numberAt(first, 7)
  if (bits !== 8 && bits !== 16) throw unsupportedOperation('Unsupported PAR pixel size')
  const sampleType = bits === 16 ? ('uint16' as const) : ('uint8' as const)
  const planeBytes = width * height * (bits / 8)
  const payloadBytes = planeBytes * rows.length
  if (!Number.isSafeInteger(payloadBytes)) throw limitExceeded('PAR payload exceeds safe integers')
  const { axes, affine, orientation, thickness, gap, sliceStep } = imageGeometry(
    first,
    [width, height, depth],
    angles,
    center,
    resourceId,
  )
  const images: ImageRow[] = []
  const seen = new Uint8Array(rows.length)
  const echoTimesMs: number[] = [],
    dynamicTimesSeconds: number[] = []
  for (const line of rows) {
    const row = line.split(/\s+/u)
    if (row.length !== columns) throw invalidInput('Invalid PAR image column count')
    const slice = positive(numberAt(row, 0), depth),
      echo = positive(numberAt(row, 1), echoes),
      dynamic = positive(numberAt(row, 2), dynamics)
    const recIndex = numberAt(row, 6)
    const slot = slice - 1 + depth * (echo - 1 + echoes * (dynamic - 1))
    if (
      images[slot] ||
      !Number.isSafeInteger(recIndex) ||
      recIndex < 0 ||
      recIndex >= rows.length ||
      seen[recIndex]
    )
      throw invalidInput('Duplicate or invalid PAR image index')
    seen[recIndex] = 1
    if (numberAt(row, 3) !== 1 || numberAt(row, 24) !== 0)
      throw unsupportedOperation('Unsupported PAR cardiac phase or display orientation')
    // Do not flatten additional image keys into the dynamic or echo axes.
    for (const column of [4, 5, 7, 9, 10, 22, 23, 25, 28, 29, 41, 42, 48]) {
      if (column < row.length && numberAt(row, column) !== numberAt(first, column))
        throw unsupportedOperation('Mixed PAR image types or geometry')
    }
    // Row fields are rounded to two decimal places by Philips.
    for (let i = 0; i < 3; i++) {
      const offset = (center[i] ?? 0) + (slice - (depth + 1) / 2) * (sliceStep[i] ?? 0)
      if (
        Math.abs(numberAt(row, 16 + i) - (angles[i] ?? 0)) > 0.01 ||
        Math.abs(numberAt(row, 19 + i) - offset) > 0.05
      )
        throw unsupportedOperation('Irregular PAR slice geometry')
    }
    const echoTime = numberAt(row, 30),
      dynamicTime = numberAt(row, 31)
    if (
      (echoTimesMs[echo - 1] ?? echoTime) !== echoTime ||
      (dynamicTimesSeconds[dynamic - 1] ?? dynamicTime) !== dynamicTime
    )
      throw unsupportedOperation('Inconsistent PAR scan times')
    echoTimesMs[echo - 1] = echoTime
    dynamicTimesSeconds[dynamic - 1] = dynamicTime
    const rescaleIntercept = numberAt(row, 11),
      rescaleSlope = numberAt(row, 12),
      scaleSlope = numberAt(row, 13)
    images[slot] = { slice, echo, dynamic, recIndex, rescaleIntercept, rescaleSlope, scaleSlope }
  }
  if (echoes > 1) axes.push(timingAxis('echo', echoTimesMs, resourceId))
  if (dynamics > 1) axes.push(timingAxis('dynamic', dynamicTimesSeconds, resourceId))
  return {
    axes,
    sampleType,
    planeBytes,
    payloadBytes,
    images,
    metadata: {
      version,
      affine,
      orientation,
      thickness,
      gap,
      repetitionTimeMs,
      echoTimesMs,
      dynamicTimesSeconds,
      imageType: numberAt(first, 4),
      sequence: numberAt(first, 5),
      bits,
    },
  }
}
