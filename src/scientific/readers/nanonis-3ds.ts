import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import type { RasterBlock } from '../../raster.ts'
import { type ImageSource, readExactly } from '../../source.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  normalizeScientificSeriesReadRequest,
  type ScientificAxisDescriptor,
  type ScientificDataset,
  type ScientificPlaneReadRequest,
  type ScientificSeriesBlock,
  type ScientificSeriesReadRequest,
} from '../dataset.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { indexAxis, viewOf } from './microscopy-shared.ts'
import { arrayDocument } from './shared.ts'

export const nanonis3dsReaderDescriptor = Object.freeze({
  id: 'purejsimage/nanonis-3ds',
  version: '1.0.0',
  format: 'Nanonis 3DS',
  extensions: Object.freeze(['3ds']),
  mediaTypes: Object.freeze(['application/x-nanonis-3ds']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'multiple', axes: 'ranked' }),
})

const signature = /^Grid dim="\d+ x \d+"\r?\nGrid settings=/u

const readHeader = async (context: ScientificOpenContext) => {
  const { source } = context.primary
  const budget = Math.min(source.size, 262_144)
  const decoder = new TextDecoder('latin1')
  // One character per byte keeps the binary offset exact even for non-ASCII units.
  let text = ''
  const marker = /\n:HEADER_END:\r?\n/gu
  while (text.length < budget) {
    throwIfAborted(context.signal)
    marker.lastIndex = Math.max(0, text.length - 16)
    const length = Math.min(4096, budget - text.length)
    text += decoder.decode(await readExactly(source, text.length, length, context))
    if (!signature.test(text)) throw invalidInput('Invalid Nanonis 3DS header')
    const end = marker.exec(text)
    if (!end) continue
    const fields = new Map<string, string>()
    for (const line of text.slice(0, end.index).split(/\r?\n/u)) {
      const separator = line.indexOf('=')
      if (separator < 1) throw invalidInput('Malformed Nanonis 3DS header field')
      const key = line.slice(0, separator).trim()
      if (fields.has(key)) throw invalidInput('Duplicate Nanonis 3DS header field')
      const value = line.slice(separator + 1).trim()
      fields.set(key, value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value)
    }
    return { fields, offset: marker.lastIndex }
  }
  if (budget < source.size) throw limitExceeded('Nanonis 3DS header exceeds 256 KiB')
  throw invalidInput('Missing Nanonis 3DS header terminator')
}

const positiveInteger = (value?: string) => {
  if (!value || !/^\d+$/u.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1)
    throw invalidInput('Invalid Nanonis 3DS integer')
  return Number(value)
}

const setting = (text: string) => {
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/u.test(text) || !Number.isFinite(Number(text)))
    throw invalidInput('Invalid Nanonis 3DS grid setting')
  return Number(text)
}

const names = (value?: string) => {
  const list = (value ?? '').split(';').map((name) => name.trim())
  if (list.some((name) => !name || name.length > 256) || new Set(list).size !== list.length)
    throw invalidInput('Missing or ambiguous Nanonis 3DS field names')
  return list
}

const layout = async (context: ScientificOpenContext) => {
  const { fields, offset } = await readHeader(context)
  const channels = names(fields.get('Channels'))
  const bias = channels.indexOf('Bias (V)')
  if (
    fields.get('Filetype') !== 'Linear' ||
    fields.get('Sweep Signal') !== 'Bias (V)' ||
    (fields.get('Bias Spectroscopy>Sweep mode') ?? 'Linear') !== 'Linear' ||
    (fields.get('Bias Spectroscopy>backward sweep') ?? 'FALSE') !== 'FALSE' ||
    channels.some((name) => /\[bwd\]/iu.test(name)) ||
    bias < 0
  )
    throw unsupportedOperation(
      'Nanonis 3DS requires a linear forward sweep with a Bias (V) channel',
    )
  const dimensions = fields.get('Grid dim')?.split(' x ')
  const width = positiveInteger(dimensions?.[0])
  const height = positiveInteger(dimensions?.[1])
  const points = positiveInteger(fields.get('Points'))
  const count = positiveInteger(fields.get('# Parameters (4 byte)'))
  const bytes = positiveInteger(fields.get('Experiment size (bytes)'))
  // At most two calibration ranges per point. Bound both the total scan
  // (512 MiB) and the coordinate lists normalized into each channel.
  if (
    width * height > 524_288 ||
    points > 65_536 ||
    count > 1024 ||
    channels.length > 64 ||
    (width + height + points) * channels.length > 1_048_576 ||
    width * height * (count + points) > 134_217_728
  )
    throw limitExceeded('Nanonis 3DS grid or calibration exceeds reader limits')
  if (width < 2 || height < 2 || points < 2)
    throw unsupportedOperation('Nanonis 3DS requires a two-dimensional grid and a bias sweep')
  const parameters = names(
    [fields.get('Fixed parameters'), fields.get('Experiment parameters')].join(';'),
  )
  if (count !== parameters.length || bytes !== channels.length * points * 4)
    throw invalidInput('Nanonis 3DS record size disagrees with its parameters or channels')
  const stride = count * 4 + bytes
  if (offset + width * height * stride !== context.primary.source.size)
    throw invalidInput('Nanonis 3DS payload size disagrees with the declared grid')
  const settings = (fields.get('Grid settings') ?? '').split(';').map(setting)
  const [centerX, centerY, sizeX, sizeY, angle] = settings
  if (
    settings.length !== 5 ||
    centerX === undefined ||
    centerY === undefined ||
    !sizeX ||
    !sizeY ||
    sizeX < 0 ||
    sizeY < 0
  )
    throw invalidInput('Invalid Nanonis 3DS grid geometry')
  if (angle !== 0) throw unsupportedOperation('Rotated Nanonis 3DS grids are unsupported')
  const field = (name: string) => {
    const index = parameters.indexOf(name)
    if (index < 0) throw unsupportedOperation(`Missing Nanonis 3DS parameter ${name}`)
    return index * 4
  }
  return {
    width,
    height,
    points,
    channels,
    bias,
    offset,
    stride,
    centerX,
    centerY,
    sizeX,
    sizeY,
    channelOffset: count * 4,
    start: field('Sweep Start'),
    end: field('Sweep End'),
    x: field('X (m)'),
    y: field('Y (m)'),
  }
}

type Grid = Awaited<ReturnType<typeof layout>>

const checkPosition = (
  axis: number[],
  index: number,
  position: number,
  center: number,
  size: number,
) => {
  const step = size / axis.length
  const expected = center + (index - (axis.length - 1) / 2) * step
  // Header settings are rounded decimals. Demand the same stored position on
  // every pass along an axis and a match within 1/16 of the nominal grid cell.
  if (
    !Number.isFinite(position) ||
    !step ||
    Math.abs(position - expected) > step / 16 ||
    (index > 0 && position <= (axis[index - 1] ?? -Infinity)) ||
    (axis[index] !== undefined && axis[index] !== position)
  )
    throw unsupportedOperation('Nanonis 3DS requires a regular X-fast grid')
  axis[index] = position
}

// Each point starts with fixed and experiment parameters, then one float32
// vector per channel. Applied Voltage measured (V) is a separate signal.
const calibration = async (context: ScientificOpenContext, grid: Grid) => {
  const { source, id: resourceId } = context.primary
  const x = new Array<number>(grid.width)
  const y = new Array<number>(grid.height)
  const volts: number[] = []
  const parameterBytes = Math.max(grid.start, grid.end, grid.x, grid.y) + 4
  const biasOffset = grid.channelOffset + grid.bias * grid.points * 4
  let shared = true
  for (let i = 0; i < grid.width * grid.height; i++) {
    throwIfAborted(context.signal)
    const offset = grid.offset + i * grid.stride
    const params = viewOf(await readExactly(source, offset, parameterBytes, context))
    checkPosition(x, i % grid.width, params.getFloat32(grid.x), grid.centerX, grid.sizeX)
    checkPosition(
      y,
      Math.floor(i / grid.width),
      params.getFloat32(grid.y),
      grid.centerY,
      grid.sizeY,
    )
    const start = params.getFloat32(grid.start)
    const end = params.getFloat32(grid.end)
    if (!Number.isFinite(start) || !Number.isFinite(end) || start === end)
      throw invalidInput('Invalid Nanonis 3DS sweep limits')
    throwIfAborted(context.signal)
    const data = viewOf(await readExactly(source, offset + biasOffset, grid.points * 4, context))
    if (data.getFloat32(0) !== start || data.getFloat32((grid.points - 1) * 4) !== end)
      throw invalidInput('Nanonis 3DS Bias (V) disagrees with the local sweep limits')
    const step = (end - start) / (grid.points - 1)
    // Allow float32 rounding in the linearity check. Sharing the axis still
    // requires every stored coordinate to match exactly across the grid.
    const tolerance = Math.max(Math.abs(start), Math.abs(end)) * 5e-7
    let previous = start
    for (let k = 0; k < grid.points; k++) {
      const value = data.getFloat32(k * 4)
      if (
        !Number.isFinite(value) ||
        (k > 0 && (value - previous) * step <= 0) ||
        Math.abs(value - (start + k * step)) > tolerance
      )
        throw unsupportedOperation('Nanonis 3DS requires a monotonic linear bias vector')
      previous = value
      if (i === 0) volts.push(value)
      else if (volts[k] !== value) shared = false
    }
  }
  const spatial = (id: string, values: number[]): ScientificAxisDescriptor => ({
    id,
    kind: 'space',
    length: values.length,
    unit: 'm',
    coordinates: { type: 'lookup', values },
    calibration: { kind: 'embedded', resourceId, locator: `${id.toUpperCase()} (m)` },
  })
  const axis: ScientificAxisDescriptor = shared
    ? {
        id: 'bias',
        name: 'Bias',
        kind: 'spectral',
        length: grid.points,
        unit: 'V',
        coordinates: { type: 'lookup', values: volts },
        calibration: { kind: 'embedded', resourceId, locator: 'Bias (V)' },
      }
    : indexAxis('sample', grid.points)
  return { axes: [spatial('x', x), spatial('y', y)], axis }
}

const format = Object.freeze({ sampleType: 'float32', channels: 1, planar: false })

const dataset = (
  source: ImageSource,
  grid: Grid,
  axes: ScientificAxisDescriptor[],
  field: number,
  name: string,
  sweep?: ScientificAxisDescriptor,
): ScientificDataset => {
  const unit = /\(([^()]+)\)$/u.exec(name)?.[1]
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: sweep ? [...axes, sweep] : axes,
    sampleType: 'float32',
    components: [{ id: 'value', kind: 'scalar', name, ...(unit ? { unit } : {}) }],
    metadata: {
      nanonis3ds: {
        biasDataset: `channel/${grid.bias}`,
        startDataset: 'sweep/start',
        endDataset: 'sweep/end',
      },
    },
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
      ...(sweep ? { seriesReads: { kind: 'axes' as const, axes: [sweep.id] } } : {}),
    },
  })
  const position = (x: number, y: number, sample: number) =>
    grid.offset + (y * grid.width + x) * grid.stride + field + sample * 4
  const readPlane = async function* (
    request: Readonly<ScientificPlaneReadRequest>,
  ): AsyncIterable<RasterBlock> {
    const plane = normalizeScientificPlaneReadRequest(descriptor, request)
    const index = plane.fixedIndices[0]?.index ?? 0
    // Bound source spans including skipped channels to 1 MiB. Copy native
    // big-endian bits to retain signed zeros and NaN payloads.
    const batch = Math.floor((1_048_576 - 4) / grid.stride) + 1
    for (let y = plane.y; y < plane.y + plane.height; y++) {
      for (let x = plane.x; x < plane.x + plane.width; x += batch) {
        throwIfAborted(plane.signal)
        const width = Math.min(batch, plane.x + plane.width - x)
        const bytes = (width - 1) * grid.stride + 4
        const input = viewOf(await readExactly(source, position(x, y, index), bytes, plane))
        throwIfAborted(plane.signal)
        const data = new Uint8Array(width * 4)
        const output = viewOf(data)
        for (let i = 0; i < width; i++) output.setUint32(i * 4, input.getUint32(i * grid.stride))
        yield { x, y, width, height: 1, stride: data.length, format, data }
      }
    }
  }
  if (!sweep) return Object.freeze({ descriptor, readPlane })
  return Object.freeze({
    descriptor,
    readPlane,
    async *readSeries(
      request: Readonly<ScientificSeriesReadRequest>,
    ): AsyncIterable<ScientificSeriesBlock> {
      const selected = normalizeScientificSeriesReadRequest(descriptor, request)
      const { start, length, signal } = selected
      throwIfAborted(signal)
      const x = selected.fixedIndices[0]?.index ?? 0
      const y = selected.fixedIndices[1]?.index ?? 0
      const data = await readExactly(source, position(x, y, start), length * 4, selected)
      throwIfAborted(signal)
      yield { start, length, format, data: Uint8Array.from(data) }
    },
  })
}

export const nanonis3dsReader: ScientificReader = Object.freeze({
  descriptor: nanonis3dsReaderDescriptor,
  matchesHeader: (bytes: Uint8Array) =>
    signature.test(new TextDecoder().decode(bytes.subarray(0, 96))),
  async probe(context: Readonly<ScientificOpenContext>) {
    const prefix = await context.primary.source.read(0, 96, context)
    return { confidence: signature.test(new TextDecoder().decode(prefix)) ? 1 : 0 }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    const { source } = context.primary
    const grid = await layout(context)
    const { axes, axis } = await calibration(context, grid)
    const datasets = grid.channels.map((name, index) => ({
      id: `channel/${index}`,
      name,
      dataset: dataset(
        source,
        grid,
        axes,
        grid.channelOffset + index * grid.points * 4,
        name,
        axis,
      ),
    }))
    for (const limit of ['start', 'end'] as const) {
      const name = limit === 'start' ? 'Sweep Start (V)' : 'Sweep End (V)'
      datasets.push({
        id: `sweep/${limit}`,
        name,
        dataset: dataset(source, grid, axes, grid[limit], name),
      })
    }
    return arrayDocument(context, nanonis3dsReaderDescriptor, datasets, {
      width: grid.width,
      height: grid.height,
      points: grid.points,
      channels: grid.channels,
      sharedSweep: axis.kind === 'spectral',
    })
  },
})
