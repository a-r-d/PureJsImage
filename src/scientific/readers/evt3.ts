import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput } from '../../errors.ts'
import type { RasterBlock } from '../../raster.ts'
import type { ImageSource } from '../../source.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificMetadataObject,
  normalizeScientificPlaneReadRequest,
  type ScientificDataset,
  type ScientificPlaneReadRequest,
} from '../dataset.ts'
import {
  type Evt3Index,
  type Evt3Polarity,
  evt3EventLimit,
  evt3Map,
  evt3Prefix,
  evt3Signature,
  indexEvt3,
} from '../formats/evt3.ts'
import {
  createScientificDatasetIdentity,
  identifyScientificDataset,
  type ScientificDatasetIdentity,
  type ScientificDocument,
  type ScientificOpenContext,
  type ScientificReader,
} from '../reader.ts'
import { indexAxis } from './microscopy-shared.ts'

export const evt3ReaderDescriptor = Object.freeze({
  id: 'purejsimage/evt3',
  version: '1.0.0',
  format: 'Prophesee EVT3',
  extensions: Object.freeze(['raw', 'evt3']),
  mediaTypes: Object.freeze(['application/x-prophesee-evt3']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'multiple', axes: 'ranked' }),
})

/** Inclusive sensor timestamps in microseconds, extended across 24-bit rollovers. */
export interface Evt3TimeWindow {
  readonly fromUs: number
  readonly toUs: number
}

export interface Evt3ReaderOptions {
  readonly timeWindow?: Evt3TimeWindow
  /** Maximum number of decoded change-detection events in the recording. */
  readonly maxEvents?: number
}

const format = Object.freeze({ sampleType: 'uint32', channels: 1, planar: false })

const counts = (
  source: ImageSource,
  index: Evt3Index,
  polarity: Evt3Polarity,
  fromUs: number,
  toUs: number,
): ScientificDataset => {
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: [indexAxis('x', index.width, 'space'), indexAxis('y', index.height, 'space')],
    sampleType: format.sampleType,
    components: [{ id: 'events', kind: 'intensity', unit: 'counts' }],
    metadata: { evt3: { polarity, timeWindow: { fromUs, toUs } } },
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
      const data = await evt3Map(source, index, { plane, fromUs, toUs, polarity })
      throwIfAborted(plane.signal)
      const { x, y, width, height } = plane
      yield { x, y, width, height, stride: width * 4, format, data }
    },
  })
}

const validateWindow = (window: Evt3TimeWindow) => {
  const fromUs = window?.fromUs
  const toUs = window?.toUs
  if (!Number.isSafeInteger(fromUs) || !Number.isSafeInteger(toUs) || fromUs < 0 || toUs < fromUs)
    throw invalidInput('EVT3 requires integer timestamps with 0 <= fromUs <= toUs')
  return { fromUs, toUs }
}

interface Recording {
  readonly index: Evt3Index
  readonly source: ImageSource
  readonly identity: ScientificDatasetIdentity
  readonly signal: AbortSignal | undefined
}

// The registry's evidence wrapper preserves the immutable dataset summaries.
// Tie the restart index to their lifetime without putting it into JSON metadata.
const recordings = new WeakMap<ScientificDocument['datasets'], Recording>()

const maps = (recording: Recording, window?: Evt3TimeWindow): ScientificDocument => {
  const { index, identity, source, signal } = recording
  const { width, height, firstUs, lastUs, events, onEvents, words, rollovers } = index
  const { fromUs, toUs } = window ?? { fromUs: firstUs, toUs: lastUs }
  const datasets = new Map<string, ScientificDataset>()
  const entry = (polarity: Evt3Polarity, name: string) => {
    const id = window ? `${polarity}-${fromUs}-${toUs}` : polarity
    const key = Object.freeze({ ...identity, datasetId: id })
    const dataset = counts(source, index, polarity, fromUs, toUs)
    datasets.set(id, identifyScientificDataset(dataset, key))
    return Object.freeze({ id, name, descriptor: dataset.descriptor, identity: key })
  }
  const summaries = Object.freeze([
    entry('all', 'All events'),
    entry('on', 'ON events'),
    entry('off', 'OFF events'),
  ])
  recordings.set(summaries, recording)
  return Object.freeze({
    reader: identity.reader,
    format: evt3ReaderDescriptor.format,
    datasets: summaries,
    metadata: normalizeScientificMetadataObject({
      width,
      height,
      firstUs,
      lastUs,
      events,
      onEvents,
      offEvents: events - onEvents,
      words,
      rollovers,
      timeWindow: { fromUs, toUs },
    }),
    async openDataset(id: string, options?: Readonly<AbortOptions>) {
      throwIfAborted(options?.signal ?? signal)
      const dataset = datasets.get(id)
      if (!dataset) throw invalidInput(`Unknown EVT3 dataset ${id}`)
      return dataset
    },
  })
}

/** Select another interval on an open EVT3 recording without rescanning the file. */
export const selectEvt3Window = (
  document: ScientificDocument,
  timeWindow: Evt3TimeWindow,
): ScientificDocument => {
  const recording = recordings.get(document.datasets)
  if (!recording) throw invalidInput('Expected an open EVT3 recording')
  return maps(recording, validateWindow(timeWindow))
}

/** Index the stream once on open. Each plane replays just the blocks overlapping the window. */
export const createEvt3Reader = (options: Evt3ReaderOptions = {}): ScientificReader => {
  const window = options.timeWindow === undefined ? undefined : validateWindow(options.timeWindow)
  const maxEvents = options.maxEvents ?? evt3EventLimit
  if (!Number.isSafeInteger(maxEvents) || maxEvents < 1 || maxEvents > evt3EventLimit)
    throw invalidInput(`EVT3 maxEvents must be an integer from 1 to ${evt3EventLimit}`)
  return Object.freeze({
    descriptor: evt3ReaderDescriptor,
    matchesHeader: evt3Prefix,
    async probe(context: Readonly<ScientificOpenContext>) {
      const { source } = context.primary
      const bytes = await source.read(0, Math.min(4096, source.size), context)
      return { confidence: evt3Signature(bytes) ? 1 : 0 }
    },
    async open(context: Readonly<ScientificOpenContext>) {
      const index = await indexEvt3(context, maxEvents)
      const identity = await createScientificDatasetIdentity({
        reader: evt3ReaderDescriptor,
        datasetId: 'all',
        resources: [context.primary],
      })
      throwIfAborted(context.signal)
      return maps(
        { index, identity, source: context.primary.source, signal: context.signal },
        window,
      )
    },
  })
}

export const evt3Reader = createEvt3Reader()
