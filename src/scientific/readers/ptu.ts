import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput } from '../../errors.ts'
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
import { isPtu, type PtuIndex, readPtuIndex, recordsPerRead } from '../formats/ptu.ts'
import { delayAxis, type PhotonTimeGate, selectTimeGate, timeGate } from '../formats/tcspc.ts'
import type { ScientificOpenContext, ScientificReader, ScientificResource } from '../reader.ts'
import { viewOf } from './microscopy-shared.ts'
import { arrayDocument } from './shared.ts'

export const ptuReaderDescriptor = Object.freeze({
  id: 'purejsimage/ptu',
  version: '1.0.0',
  format: 'PicoQuant PTU',
  extensions: Object.freeze(['ptu']),
  mediaTypes: Object.freeze(['application/x-picoquant-ptu']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'multiple', axes: 'ranked' }),
})

export interface PtuReaderOptions {
  /** Return a single gated intensity image instead of full intensity and decay datasets. */
  readonly timeGate?: PhotonTimeGate
}

const format = Object.freeze({ sampleType: 'uint32', channels: 1, planar: false })

// Replaying a line needs only its first sync counter and record bounds.
// Accumulate either one pixel's delay histogram or a row of selected counts.
const histogram = async (
  source: ImageSource,
  index: PtuIndex,
  options: Readonly<AbortOptions>,
  y: number,
  x: number,
  width: number,
  start: number,
  length: number,
  series: boolean,
) => {
  const first = index.first[y]
  const end = index.end[y]
  const clock = index.clock[y]
  if (first === undefined || end === undefined || clock === undefined)
    throw invalidInput('Invalid PTU line')
  const counts = new Uint32Array(series ? length : width)
  const lower = x * index.ticksPerPixel
  const upper = (x + width) * index.ticksPerPixel
  let elapsed = -clock
  // Photon times increase within a line, so the right edge ends the read.
  line: for (let base = first; base < end; base += recordsPerRead) {
    throwIfAborted(options.signal)
    const n = Math.min(end - base, recordsPerRead)
    const data = viewOf(await readExactly(source, index.offset + base * 4, n * 4, options))
    throwIfAborted(options.signal)
    for (let i = 0; i < n; i++) {
      const word = data.getUint32(i * 4, true)
      if (word >>> 28 === 15) {
        elapsed += 65536
        continue
      }
      const tick = elapsed + (word & 0xffff)
      if (tick >= upper) break line
      const delay = (word >>> 16) & 0xfff
      if (tick < lower || delay < start || delay >= start + length) continue
      const slot = series ? delay - start : Math.floor((tick - lower) / index.ticksPerPixel)
      counts[slot] = (counts[slot] ?? 0) + 1
    }
  }
  // The bounded record count fits uint32. Convert to canonical bytes in place.
  const data = new Uint8Array(counts.buffer)
  const output = viewOf(data)
  for (let i = 0; i < counts.length; i++) output.setUint32(i * 4, counts[i] ?? 0)
  return data
}

const spatial = (
  id: 'x' | 'y',
  length: number,
  step: number,
  resourceId: string,
): ScientificAxisDescriptor => ({
  id,
  kind: 'space',
  length,
  unit: 'µm',
  coordinates: { type: 'linear', origin: 0, step },
  calibration: {
    kind: 'embedded',
    resourceId,
    locator: 'ImgHdr_PixResol',
    note: 'Relative to the first pixel',
  },
})

const dataset = (
  primary: ScientificResource,
  index: PtuIndex,
  kind: 'decay' | 'intensity',
  gate?: ReturnType<typeof selectTimeGate>,
): ScientificDataset => {
  const { source, id } = primary
  const {
    width,
    height,
    bins,
    stepNs,
    pixelSize,
    photons,
    overflows,
    detector,
    ticksPerPixel,
    syncSeconds,
  } = index
  const decay = kind === 'decay'
  const axes = [spatial('x', width, pixelSize, id), spatial('y', height, pixelSize, id)]
  if (decay)
    axes.push(
      delayAxis(bins, stepNs, id, 'MeasDesc_Resolution', 'dtime * MeasDesc_Resolution * 1e9'),
    )
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes,
    sampleType: format.sampleType,
    components: [{ id: 'photons', kind: 'intensity', unit: 'counts' }],
    metadata: {
      ptu: {
        kind,
        recordType: 'PicoHarp 300 T3',
        detector,
        photons,
        overflows,
        ticksPerPixel,
        syncSeconds,
        bins,
        stepNs,
        ...(gate ? { timeGate: gate } : {}),
      },
    },
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
      ...(decay ? { seriesReads: { kind: 'axes' as const, axes: ['delay'] } } : {}),
    },
  })
  async function* readPlane(
    request: Readonly<ScientificPlaneReadRequest>,
  ): AsyncIterable<RasterBlock> {
    const plane = normalizeScientificPlaneReadRequest(descriptor, request)
    const start = gate?.start ?? plane.fixedIndices[0]?.index ?? 0
    const length = gate?.length ?? (decay ? 1 : bins)
    for (let y = plane.y; y < plane.y + plane.height; y++) {
      throwIfAborted(plane.signal)
      const data = await histogram(
        source,
        index,
        plane,
        y,
        plane.x,
        plane.width,
        start,
        length,
        false,
      )
      throwIfAborted(plane.signal)
      yield { x: plane.x, y, width: plane.width, height: 1, stride: data.length, format, data }
    }
  }
  async function* readSeries(
    request: Readonly<ScientificSeriesReadRequest>,
  ): AsyncIterable<ScientificSeriesBlock> {
    const series = normalizeScientificSeriesReadRequest(descriptor, request)
    const { start, length, fixedIndices, signal } = series
    const x = fixedIndices.find((entry) => entry.axisId === 'x')?.index ?? 0
    const y = fixedIndices.find((entry) => entry.axisId === 'y')?.index ?? 0
    throwIfAborted(signal)
    const data = await histogram(source, index, series, y, x, 1, start, length, true)
    throwIfAborted(signal)
    yield { start, length, format, data }
  }
  return Object.freeze({ descriptor, readPlane, ...(decay ? { readSeries } : {}) })
}

export const createPtuReader = (options: PtuReaderOptions = {}): ScientificReader => {
  const requested = timeGate(options.timeGate)
  return Object.freeze({
    descriptor: ptuReaderDescriptor,
    matchesHeader: isPtu,
    async probe(context: Readonly<ScientificOpenContext>) {
      return { confidence: isPtu(await context.primary.source.read(0, 8, context)) ? 1 : 0 }
    },
    async open(context: Readonly<ScientificOpenContext>) {
      throwIfAborted(context.signal)
      const index = await readPtuIndex(context)
      const { width, height, bins, stepNs, count, photons, overflows } = index
      const gate = selectTimeGate(requested, bins, stepNs)
      const datasets = gate
        ? [
            {
              id: `gate-${gate.fromNs}-${gate.toNs}`,
              name: 'Gated intensity',
              dataset: dataset(context.primary, index, 'intensity', gate),
            },
          ]
        : [
            {
              id: 'intensity',
              name: 'Intensity',
              dataset: dataset(context.primary, index, 'intensity'),
            },
            { id: 'decay', name: 'Decay', dataset: dataset(context.primary, index, 'decay') },
          ]
      return arrayDocument(context, ptuReaderDescriptor, datasets, {
        width,
        height,
        bins,
        stepNs,
        records: count,
        photons,
        overflows,
      })
    },
  })
}
export const ptuReader = createPtuReader()
