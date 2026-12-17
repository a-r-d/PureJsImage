import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, unsupportedOperation } from '../../errors.ts'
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
import { type ImzmlArray, type ImzmlIndex, readImzmlIndex } from '../formats/imzml-index.ts'
import {
  normalizeScientificRelativeName,
  type ScientificOpenContext,
  type ScientificReader,
  type ScientificResource,
} from '../reader.ts'
import { reduceSpectralRange } from '../spectral.ts'
import { viewOf } from './microscopy-shared.ts'
import { resourceHasHint, singleDatasetDocument } from './shared.ts'

export const imzmlReaderDescriptor = Object.freeze({
  id: 'purejsimage/imzml',
  version: '1.0.0',
  format: 'imzML + IBD',
  extensions: Object.freeze(['imzml']),
  mediaTypes: Object.freeze(['application/x-imzml+xml']),
  capabilities: Object.freeze({ resources: 'companion-pair', datasets: 'single', axes: 'ranked' }),
})

interface Point {
  readonly x: number
  readonly y: number
}
interface MassWindow {
  readonly from: number
  readonly to: number
  readonly reduction: 'sum' | 'mean'
}

/**
 * Choose a zero-based point or a map over an inclusive m/z interval.
 * Processed spectra have separate mass axes and require one of these selections.
 * A processed pixel with no matching masses has a zero sum and an undefined (NaN) mean.
 */
export type ImzmlReaderOptions =
  | { readonly point: Point; readonly massWindow?: never }
  | { readonly massWindow: MassWindow; readonly point?: never }

const position = (index: ImzmlIndex, x: number, y: number) => {
  const spectrum = index.spectra[y * index.width + x]
  if (x >= index.width || y >= index.height || !spectrum)
    throw invalidInput('imzML point is outside the scan')
  return spectrum
}

const component = (unit: string | undefined) => ({
  id: 'intensity',
  kind: 'intensity' as const,
  ...(unit ? { unit } : {}),
})

// Collect the shared/point calibration once. For a processed ion map, validate
// the local mass axis and keep just the matching contiguous intensity span.
const masses = async (
  source: ImageSource,
  mz: ImzmlArray,
  options: Readonly<AbortOptions>,
  selection: MassWindow | number[],
) => {
  throwIfAborted(options.signal)
  const data = viewOf(await readExactly(source, mz.offset, mz.length * mz.bytes, options))
  throwIfAborted(options.signal)
  const collect = Array.isArray(selection)
  let previous = 0
  let start = 0
  let length = 0
  for (let i = 0; i < mz.length; i++) {
    const value = mz.bytes === 4 ? data.getFloat32(i * 4, true) : data.getFloat64(i * 8, true)
    if (!Number.isFinite(value) || value <= previous)
      throw invalidInput('imzML requires positive, strictly increasing m/z values')
    previous = value
    if (collect) selection.push(value)
    else if (value < selection.from) start++
    else if (value <= selection.to) length++
  }
  return { start, length }
}

// Preserve signed zero and NaN payloads when copying little-endian IBD samples.
const copySamples = (input: Uint8Array, bytes: number, output: Uint8Array, offset: number) => {
  for (let i = 0; i < input.length; i += bytes)
    for (let j = bytes - 1; j >= 0; j--) output[offset++] = input[i + j] ?? 0
}

const spectralDataset = async (
  ibd: ScientificResource,
  index: ImzmlIndex,
  options: Readonly<AbortOptions>,
  point?: Point,
): Promise<ScientificDataset> => {
  const { mz, intensity } = position(index, point?.x ?? 0, point?.y ?? 0)
  const { source } = ibd
  const values: number[] = []
  await masses(source, mz, options, values)
  const axis: ScientificAxisDescriptor = {
    id: 'mz',
    name: 'Mass-to-charge ratio',
    kind: 'spectral',
    length: mz.length,
    unit: 'm/z',
    coordinates: { type: 'lookup', values },
    calibration: {
      kind: 'embedded',
      resourceId: ibd.id,
      locator: `MS:1000514 at byte ${mz.offset}`,
    },
  }
  const { bytes, unit } = intensity
  const format = Object.freeze({
    sampleType: bytes === 4 ? 'float32' : 'float64',
    channels: 1,
    planar: false,
  })
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: point ? [axis] : [...index.axes, axis],
    sampleType: format.sampleType,
    components: [component(unit)],
    metadata: {
      imzml: {
        uuid: index.uuid,
        mode: index.mode,
        ...(point ? { point: { x: point.x, y: point.y } } : {}),
      },
    },
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: point ? { kind: 'none' } : { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
      seriesReads: { kind: 'axes', axes: ['mz'] },
    },
  })
  return Object.freeze({
    descriptor,
    async *readPlane(request: Readonly<ScientificPlaneReadRequest>): AsyncIterable<RasterBlock> {
      const plane = normalizeScientificPlaneReadRequest(descriptor, request)
      const band = plane.fixedIndices[0]?.index ?? 0
      const { x, width, signal } = plane
      const stride = width * bytes
      for (let y = plane.y; y < plane.y + plane.height; y++) {
        const data = new Uint8Array(stride)
        for (let i = 0; i < width; i++) {
          throwIfAborted(signal)
          const { offset } = position(index, x + i, y).intensity
          const sample = await readExactly(source, offset + band * bytes, bytes, plane)
          copySamples(sample, bytes, data, i * bytes)
        }
        throwIfAborted(signal)
        yield { x, y, width, height: 1, stride, format, data }
      }
    },
    async *readSeries(
      request: Readonly<ScientificSeriesReadRequest>,
    ): AsyncIterable<ScientificSeriesBlock> {
      const series = normalizeScientificSeriesReadRequest(descriptor, request)
      const { start, length, signal, fixedIndices } = series
      const x = point?.x ?? fixedIndices.find((a) => a.axisId === 'x')?.index ?? 0
      const y = point?.y ?? fixedIndices.find((a) => a.axisId === 'y')?.index ?? 0
      const { offset } = position(index, x, y).intensity
      throwIfAborted(signal)
      const input = await readExactly(source, offset + start * bytes, length * bytes, series)
      throwIfAborted(signal)
      const data = new Uint8Array(input.length)
      copySamples(input, bytes, data, 0)
      yield { start, length, format, data }
    },
  })
}

const ionMap = (source: ImageSource, index: ImzmlIndex, window: MassWindow): ScientificDataset => {
  const { unit, bytes } = position(index, 0, 0).intensity
  const { from, to, reduction } = window
  const format = Object.freeze({ sampleType: 'float64', channels: 1, planar: false })
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: index.axes,
    sampleType: format.sampleType,
    components: [component(unit)],
    noDataValue: Number.NaN,
    metadata: {
      imzml: {
        uuid: index.uuid,
        mode: index.mode,
        massWindow: { from, to, reduction, unit: 'm/z' },
      },
    },
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
    },
  })
  return Object.freeze({
    descriptor,
    async *readPlane(request: Readonly<ScientificPlaneReadRequest>): AsyncIterable<RasterBlock> {
      const plane = normalizeScientificPlaneReadRequest(descriptor, request)
      const { x, width, signal } = plane
      const stride = width * 8
      for (let y = plane.y; y < plane.y + plane.height; y++) {
        const data = new Uint8Array(stride)
        const output = viewOf(data)
        for (let i = 0; i < width; i++) {
          const { mz, intensity } = position(index, x + i, y)
          const { start, length } = await masses(source, mz, plane, window)
          let sum = 0
          if (length > 0) {
            const offset = intensity.offset + start * bytes
            const selected = viewOf(await readExactly(source, offset, length * bytes, plane))
            for (let j = 0; j < length; j++) {
              const value =
                bytes === 4 ? selected.getFloat32(j * 4, true) : selected.getFloat64(j * 8, true)
              sum += Number.isFinite(value) ? value : Number.NaN
            }
          }
          // An empty mass interval has a zero sum and no defined mean.
          output.setFloat64(i * 8, reduction === 'sum' ? sum : sum / length)
        }
        throwIfAborted(signal)
        yield { x, y, width, height: 1, stride, format, data }
      }
    },
  })
}

const companion = async (context: Readonly<ScientificOpenContext>) => {
  const { primary, companions } = context
  const name = normalizeScientificRelativeName(primary.name)
  if (!/\.imzml$/i.test(name)) throw invalidInput('Expected an imzML filename')
  for (const suffix of ['.ibd', '.IBD']) {
    const ibd = await companions?.resolve(
      { kind: 'relative-name', name: name.slice(0, -6) + suffix },
      context,
    )
    throwIfAborted(context.signal)
    if (ibd && ibd.id !== primary.id) return ibd
  }
  throw invalidInput('Missing imzML IBD companion')
}

export const createImzmlReader = (options?: ImzmlReaderOptions): ScientificReader => {
  const point = options?.point && { x: options.point.x, y: options.point.y }
  const window = options?.massWindow && { ...options.massWindow }
  if (options !== undefined && Boolean(point) === Boolean(window))
    throw invalidInput('Select one imzML point or mass window')
  if (
    point &&
    (!Number.isSafeInteger(point.x) || !Number.isSafeInteger(point.y) || point.x < 0 || point.y < 0)
  )
    throw invalidInput('imzML requires zero-based integer point indices')
  if (
    window &&
    (!Number.isFinite(window.from) ||
      !Number.isFinite(window.to) ||
      window.from > window.to ||
      (window.reduction !== 'sum' && window.reduction !== 'mean'))
  )
    throw invalidInput('imzML requires finite from <= to and a sum or mean')
  return Object.freeze({
    descriptor: imzmlReaderDescriptor,
    async probe(context: Readonly<ScientificOpenContext>) {
      const { primary } = context
      const { extensions, mediaTypes } = imzmlReaderDescriptor
      if (!resourceHasHint(primary, extensions, mediaTypes)) return { confidence: 0 }
      const prefix = new TextDecoder().decode(
        await primary.source.read(0, Math.min(primary.source.size, 4096), context),
      )
      return {
        confidence: /<mzML[\s>]/.test(prefix) && /IMS:10000(?:30|31|80)/.test(prefix) ? 0.99 : 0,
      }
    },
    async open(context: Readonly<ScientificOpenContext>) {
      throwIfAborted(context.signal)
      const ibd = await companion(context)
      const index = await readImzmlIndex(context, ibd)
      const { mode, uuid, width, height } = index
      let dataset: ScientificDataset
      if (mode === 'processed' && !point) {
        if (!window)
          throw unsupportedOperation('Processed imzML requires a point or massWindow selection')
        dataset = ionMap(ibd.source, index, window)
      } else {
        const stored = await spectralDataset(ibd, index, context, point)
        dataset = window ? reduceSpectralRange(stored, { ...window, spectralAxis: 'mz' }) : stored
      }
      return singleDatasetDocument({
        context,
        resources: [context.primary, ibd],
        reader: imzmlReaderDescriptor,
        metadata: { mode, uuid, width, height },
        datasetId: point
          ? `point-${point.x}-${point.y}`
          : window
            ? `ion-${window.reduction}-${window.from}-${window.to}`
            : 'image',
        dataset,
      })
    },
  })
}

export const imzmlReader = createImzmlReader()
