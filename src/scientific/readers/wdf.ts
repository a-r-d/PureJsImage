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
import { checkExtent, uint64, viewOf } from './microscopy-shared.ts'
import { singleDatasetDocument } from './shared.ts'

export const wdfReaderDescriptor = Object.freeze({
  id: 'purejsimage/wdf',
  version: '1.0.0',
  format: 'Renishaw WiRE WDF',
  extensions: Object.freeze(['wdf']),
  mediaTypes: Object.freeze(['application/x-renishaw-wdf']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'single', axes: 'ranked' }),
})

const signature = (bytes: Uint8Array) =>
  bytes.length >= 4 && bytes[0] === 87 && bytes[1] === 68 && bytes[2] === 70 && bytes[3] === 49

interface Block {
  readonly offset: number
  readonly size: number
}

// Every block includes its 16-byte header in the stored length. Skip optional
// image, annotation and vendor metadata payloads, even when tags repeat.
const mapBlocks = async (context: ScientificOpenContext) => {
  const { source } = context.primary
  const blocks = new Map<string, Block>()
  const text = new TextDecoder()
  let offset = 512
  let count = 0
  while (offset < source.size) {
    throwIfAborted(context.signal)
    if (++count > 4096) throw limitExceeded('WDF exceeds 4096 blocks')
    checkExtent(offset, 16, source.size)
    const header = await readExactly(source, offset, 16, context)
    const name = text.decode(header.subarray(0, 4))
    const length = uint64(viewOf(header), 8)
    if (length < 16) throw invalidInput('WDF block is shorter than its header')
    checkExtent(offset, length, source.size)
    if (name === 'WDF1') throw unsupportedOperation('Multiple WDF headers are unsupported')
    if (name === 'DATA' || name === 'WMAP' || name === 'XLST' || name === 'ORGN') {
      if (blocks.has(name)) throw invalidInput(`Duplicate WDF ${name} block`)
      blocks.set(name, { offset: offset + 16, size: length - 16 })
    }
    offset += length
  }
  const data = blocks.get('DATA')
  const map = blocks.get('WMAP')
  const coordinates = blocks.get('XLST')
  const origins = blocks.get('ORGN')
  if (!data || !map || !coordinates || !origins)
    throw unsupportedOperation('WDF requires a map with DATA, WMAP, XLST and ORGN')
  return { data, map, coordinates, origins }
}

interface Grid {
  readonly width: number
  readonly height: number
  readonly yFast: boolean
  readonly bands: number
}

const spatialAxes = async (
  context: ScientificOpenContext,
  grid: Grid,
  map: DataView,
  origins: Block,
  records: number,
) => {
  const { source, id: resourceId } = context.primary
  const points = grid.width * grid.height
  const size = 24 + points * 8
  if (records < 2 || records > 128 || origins.size !== 4 + size * records)
    throw invalidInput('Invalid WDF origin table size')
  const count = viewOf(await readExactly(source, origins.offset, 4, context)).getUint32(0, true)
  if (count !== records) throw invalidInput('WDF origin count disagrees with the header')
  const axes = new Map<string, ScientificAxisDescriptor>()
  for (let i = 0; i < count; i++) {
    const offset = origins.offset + 4 + i * size
    const record = viewOf(await readExactly(source, offset, 24, context))
    // The top bit marks a primary origin. Types 3 and 4 are the stage axes.
    const type = record.getUint32(0, true) & 0x7fffffff
    if (type !== 3 && type !== 4) continue
    if (record.getUint32(4, true) !== 5)
      throw unsupportedOperation('WDF stage axes must use micrometers')
    const id = type === 3 ? 'x' : 'y'
    if (axes.has(id)) throw unsupportedOperation('WDF has ambiguous stage coordinates')
    const length = id === 'x' ? grid.width : grid.height
    const stride = id === 'x' ? (grid.yFast ? grid.height : 1) : grid.yFast ? 1 : grid.width
    const start = offset + 24
    // WMAP is float32. Prefer the float64 stage values after checking the
    // endpoints and every point against the declared regular acquisition order.
    const origin = viewOf(await readExactly(source, start, 8, context)).getFloat64(0, true)
    const last = viewOf(
      await readExactly(source, start + (length - 1) * stride * 8, 8, context),
    ).getFloat64(0, true)
    const step = (last - origin) / (length - 1)
    const field = id === 'x' ? 8 : 12
    if (
      !Number.isFinite(origin) ||
      !Number.isFinite(step) ||
      step === 0 ||
      Math.fround(origin) !== map.getFloat32(field, true) ||
      Math.fround(step) !== map.getFloat32(field + 12, true)
    )
      throw unsupportedOperation('WDF origin coordinates disagree with WMAP')
    const tolerance = Math.abs(step) * 1e-6
    for (let first = 0; first < points; first += 8192) {
      throwIfAborted(context.signal)
      const n = Math.min(8192, points - first)
      const coords = viewOf(await readExactly(source, start + 8 * first, n * 8, context))
      for (let j = 0; j < n; j++) {
        const index = Math.floor((first + j) / stride) % length
        const value = coords.getFloat64(j * 8, true)
        if (!Number.isFinite(value) || Math.abs(value - (origin + index * step)) > tolerance)
          throw unsupportedOperation('WDF requires a regular non-serpentine map')
      }
    }
    axes.set(id, {
      id,
      kind: 'space',
      length,
      unit: 'µm',
      coordinates: { type: 'linear', origin, step },
      calibration: { kind: 'embedded', resourceId, locator: `ORGN/${id.toUpperCase()}` },
    })
  }
  const x = axes.get('x')
  const y = axes.get('y')
  if (!x || !y) throw unsupportedOperation('Missing WDF stage coordinates')
  return [x, y]
}

const shifts = async (
  context: ScientificOpenContext,
  block: Block,
  bands: number,
  laser: number,
) => {
  if (block.size !== 8 + bands * 4) throw invalidInput('WDF spectral axis length mismatch')
  const { source, id: resourceId } = context.primary
  const list = viewOf(await readExactly(source, block.offset, block.size, context))
  const unit = list.getUint32(4, true)
  if (list.getUint32(0, true) !== 1 || (unit !== 1 && unit !== 3))
    throw unsupportedOperation('WDF requires Raman shifts or wavelengths in nanometers')
  if (unit === 3 && (!Number.isFinite(laser) || laser <= 0))
    throw invalidInput('WDF wavelength conversion requires the laser wavenumber')
  const values: number[] = []
  const wavelengths: number[] = []
  for (let i = 0; i < bands; i++) {
    const sample = list.getFloat32(8 + i * 4, true)
    if (!Number.isFinite(sample) || (unit === 3 && sample <= 0))
      throw invalidInput('Invalid WDF spectral coordinate')
    if (unit === 3) wavelengths.push(sample)
    values.push(unit === 3 ? laser - 10_000_000 / sample : sample)
  }
  const axis: ScientificAxisDescriptor = {
    id: 'shift',
    name: 'Raman shift',
    kind: 'spectral',
    length: bands,
    unit: 'cm⁻¹',
    coordinates: { type: 'lookup', values },
    calibration:
      unit === 1
        ? { kind: 'embedded', resourceId, locator: 'XLST' }
        : {
            kind: 'derived',
            resourceId,
            locator: 'WDF1/laser and XLST',
            formula: 'laserWavenumber - 10000000 / wavelengthNm',
          },
  }
  return { axis, wavelengths }
}

const format = Object.freeze({ sampleType: 'float32', channels: 1, planar: false })

// Point spectra are contiguous, while a map takes one float from each spectrum.
// Swap the raw bits, preserving NaN payloads and signed zeros in both cases.
const samples = async (
  source: ImageSource,
  offset: number,
  count: number,
  stride: number,
  signal?: AbortSignal,
) => {
  throwIfAborted(signal)
  const bytes = await readExactly(
    source,
    offset,
    ((count - 1) * stride + 1) * 4,
    signal ? { signal } : {},
  )
  throwIfAborted(signal)
  const input = viewOf(bytes)
  const data = new Uint8Array(count * 4)
  const output = viewOf(data)
  for (let i = 0; i < count; i++) output.setUint32(i * 4, input.getUint32(i * stride * 4, true))
  return data
}

const mapDataset = (
  source: ImageSource,
  grid: Grid,
  offset: number,
  axes: ScientificAxisDescriptor[],
  wavelengths: number[],
  laser: number,
): ScientificDataset => {
  const { width, height, bands, yFast } = grid
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes,
    sampleType: 'float32',
    components: [{ id: 'intensity', kind: 'intensity', unit: 'counts' }],
    metadata: {
      wdf: {
        fastAxis: yFast ? 'y' : 'x',
        ...(wavelengths.length ? { wavelengthsNm: wavelengths, laserWavenumber: laser } : {}),
      },
    },
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
      seriesReads: { kind: 'axes', axes: ['shift'] },
    },
  })
  const position = (x: number, y: number, shift: number) =>
    offset + ((yFast ? x * height + y : y * width + x) * bands + shift) * 4
  return Object.freeze({
    descriptor,
    async *readPlane(request: Readonly<ScientificPlaneReadRequest>): AsyncIterable<RasterBlock> {
      const plane = normalizeScientificPlaneReadRequest(descriptor, request)
      const shift = plane.fixedIndices[0]?.index ?? 0
      // Emit rows or columns in native scan order. Bound each contiguous
      // source span to 1 MiB, including skipped bands between selected values.
      const batch = Math.floor(262144 / bands)
      // Limit the number of rows that row-oriented consumers have to
      // assemble when the scan runs down each column.
      const rows = yFast ? Math.min(batch, Math.floor(2_097_152 / plane.width)) : 1
      const columns = yFast ? 1 : batch
      for (let y = plane.y; y < plane.y + plane.height; y += rows) {
        for (let x = plane.x; x < plane.x + plane.width; x += columns) {
          const width = Math.min(columns, plane.x + plane.width - x)
          const height = Math.min(rows, plane.y + plane.height - y)
          const n = width * height
          const data = await samples(source, position(x, y, shift), n, bands, plane.signal)
          yield {
            x,
            y,
            width,
            height,
            stride: width * 4,
            format,
            data,
          }
        }
      }
    },
    async *readSeries(
      request: Readonly<ScientificSeriesReadRequest>,
    ): AsyncIterable<ScientificSeriesBlock> {
      const selected = normalizeScientificSeriesReadRequest(descriptor, request)
      const x = selected.fixedIndices.find((a) => a.axisId === 'x')?.index ?? 0
      const y = selected.fixedIndices.find((a) => a.axisId === 'y')?.index ?? 0
      const { start, length, signal } = selected
      const data = await samples(source, position(x, y, start), length, 1, signal)
      yield { start, length, format, data }
    },
  })
}

export const wdfReader: ScientificReader = Object.freeze({
  descriptor: wdfReaderDescriptor,
  matchesHeader: signature,
  async probe(context: Readonly<ScientificOpenContext>) {
    return { confidence: signature(await context.primary.source.read(0, 4, context)) ? 1 : 0 }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    const { source } = context.primary
    const bytes = await readExactly(source, 0, 512, context)
    const header = viewOf(bytes)
    if (!signature(bytes) || uint64(header, 8) !== 512) throw invalidInput('Invalid WDF1 header')
    if (
      header.getBigUint64(16, true) !== 0n ||
      header.getUint32(132, true) !== 3 ||
      header.getUint32(152, true) !== 6 ||
      header.getUint32(84, true) !== 1
    )
      throw unsupportedOperation('WDF requires unflagged, single-trace mapping data in counts')
    const bands = header.getUint32(60, true)
    const capacity = uint64(header, 64)
    if (capacity !== uint64(header, 72)) throw unsupportedOperation('Incomplete WDF acquisition')
    if (!bands || bands !== header.getUint32(88, true))
      throw invalidInput('Invalid WDF spectral dimensions')
    if (bands > 65536 || capacity > 4_194_304)
      throw limitExceeded('WDF exceeds 65536 bands or 4194304 spectra')
    const originsCount = header.getUint32(92, true)
    const laser = header.getFloat32(156, true)
    const { data, map, coordinates, origins } = await mapBlocks(context)
    if (data.size !== capacity * bands * 4) throw invalidInput('WDF DATA size mismatch')
    if (map.size !== 48) throw unsupportedOperation('Unsupported WDF map layout')
    // The map header is still needed after reading additional origin records.
    const geometry = viewOf(
      Uint8Array.from(await readExactly(source, map.offset, map.size, context)),
    )
    const flags = geometry.getUint32(0, true)
    const width = geometry.getUint32(32, true)
    const height = geometry.getUint32(36, true)
    if (
      (flags !== 0 && flags !== 2) ||
      width < 2 ||
      height < 2 ||
      geometry.getUint32(40, true) !== 1
    )
      throw unsupportedOperation('WDF requires an X-fast or Y-fast rectangular map')
    if (width * height !== capacity)
      throw invalidInput('WDF map dimensions disagree with spectrum count')
    const grid = { width, height, bands, yFast: flags === 2 }
    const axes = await spatialAxes(context, grid, geometry, origins, originsCount)
    const spectral = await shifts(context, coordinates, bands, laser)
    axes.push(spectral.axis)
    return singleDatasetDocument({
      context,
      reader: wdfReaderDescriptor,
      metadata: { width, height, bands },
      datasetId: 'image',
      dataset: mapDataset(source, grid, data.offset, axes, spectral.wavelengths, laser),
    })
  },
})
