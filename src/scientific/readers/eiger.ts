import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded } from '../../errors.ts'
import { normalizeScientificDatasetDescriptor } from '../dataset.ts'
import {
  eigerMarker,
  eigerSpatialAxis,
  readEigerMaster,
  readEigerSegment,
} from '../formats/eiger.ts'
import { probeHdf5Signature } from '../formats/hdf5.ts'
import { Hdf5ChunkCache } from '../formats/hdf5-chunk-cache.ts'
import { type Hdf5File, openHdf5File } from '../formats/hdf5-file.ts'
import { Hdf5ScientificDataset } from '../formats/hdf5-raster.ts'
import {
  normalizeScientificRelativeName,
  type ScientificOpenContext,
  type ScientificReader,
} from '../reader.ts'
import { arrayDocument, resourceHasHint } from './shared.ts'

export const eigerReaderDescriptor = Object.freeze({
  id: 'purejsimage/eiger',
  version: '1.0.0',
  format: 'EIGER NXmx',
  extensions: Object.freeze(['h5', 'hdf5', 'nxs']),
  mediaTypes: Object.freeze(['application/x-hdf5', 'application/x-nexus']),
  capabilities: Object.freeze({ resources: 'companion-set', datasets: 'single', axes: 'ranked' }),
})

export interface EigerReaderOptions {
  /** Select one 1-based data_XXXXXX segment when only part of the run is available. */
  readonly segment?: number
}

type Segment = Awaited<ReturnType<typeof readEigerSegment>> & {
  readonly offset: number
  readonly name: string
  readonly filename: string
}

// The HDF5 raster adapter requests one rectangular selection in acquisition
// coordinates. Split only its frame extent, preserving the requested spatial ROI.
const frameStorage = (segments: readonly Segment[]): Pick<Hdf5File, 'readDataset'> => ({
  async *readDataset(_path, { start, shape }, options) {
    const first = start[0] ?? 0
    const end = first + (shape[0] ?? 0)
    for (const { file, path, offset, frames } of segments) {
      if (offset >= end) break
      if (offset + frames <= first) continue
      const local = Math.max(0, first - offset)
      const count = Math.min(frames, end - offset) - local
      const selection = { start: [local, ...start.slice(1)], shape: [count, ...shape.slice(1)] }
      for await (const block of file.readDataset(path, selection, options)) {
        yield { ...block, start: [offset + (block.start[0] ?? 0), ...block.start.slice(1)] }
      }
    }
  },
})

const openRun = async (context: Readonly<ScientificOpenContext>, segment: number | undefined) => {
  const { primary, companions } = context
  const options: AbortOptions = context.signal ? { signal: context.signal } : {}
  throwIfAborted(options.signal)
  // All selected data files close together. Do not multiply the retention
  // budget by the number of segments or spend it on the master metadata.
  const evidence = context.evidence?.child('hdf5-chunks')
  const cache =
    context.hdf5ChunkCacheBytes === undefined
      ? undefined
      : new Hdf5ChunkCache(context.hdf5ChunkCacheBytes, evidence)
  const master = await openHdf5File(primary.source, { ...options, allowExternalLinkMetadata: true })
  const files = [master]
  const close = () => {
    for (const file of files) file.close()
  }
  try {
    const { description, definition, fields, segments } = await readEigerMaster(master, options)
    const prefix = primary.name?.slice(0, primary.name.lastIndexOf('/') + 1) ?? ''
    const resources = [primary]
    const ids = new Set([primary.id])
    const parts: Segment[] = []
    let length = 0
    const selected = segment === undefined ? segments : segments.slice(segment - 1, segment)
    if (!selected.length) throw invalidInput(`Missing EIGER segment ${segment}`)
    for (const { name: linkName, filename, path } of selected) {
      throwIfAborted(context.signal)
      const name = normalizeScientificRelativeName(prefix + filename)
      const resource = await companions?.resolve({ kind: 'relative-name', name }, options)
      if (!resource || ids.has(resource.id))
        throw invalidInput(`Missing or repeated EIGER companion ${name}`)
      ids.add(resource.id)
      resources.push(resource)
      const file = await openHdf5File(
        resource.source,
        {
          ...options,
          metadataCache: { maxBytes: 32768 },
          graph: { maxMetadataBytes: 131072 },
        },
        cache,
        evidence,
      )
      files.push(file)
      const part = await readEigerSegment(file, path, options)
      const prev = parts.at(-1)
      if (prev) {
        if (
          part.height !== prev.height ||
          part.width !== prev.width ||
          part.sampleType !== prev.sampleType ||
          part.datatype.byteOrder !== prev.datatype.byteOrder
        )
          throw invalidInput('Inconsistent EIGER detector shape or sample type')
        if (part.first !== (prev.last === undefined ? undefined : prev.last + 1))
          throw invalidInput('EIGER image numbers are not consecutive')
      }
      parts.push({ ...part, name: linkName, filename, offset: length })
      length += part.frames
      if (!Number.isSafeInteger(length))
        throw limitExceeded('EIGER frame count exceeds the safe integer range')
    }
    const base = parts[0]
    if (!base) throw invalidInput('No EIGER frames')
    const id = segment === undefined ? 'frames' : base.name
    const metadata = {
      eiger: {
        description,
        ...(definition ? { definition } : {}),
        ...fields,
        segments: parts.map(({ name, filename, path, offset, frames }) => ({
          name,
          filename,
          path,
          start: offset,
          frames,
        })),
        ...(base.first === undefined
          ? {}
          : { imageNumberLow: base.first, imageNumberHigh: base.first + length - 1 }),
      },
    }
    const descriptor = normalizeScientificDatasetDescriptor({
      schemaVersion: 1,
      axes: [
        { id: 'frame', kind: 'index', length, coordinates: { type: 'index' } },
        eigerSpatialAxis(fields, primary.id, 'y', base.height),
        eigerSpatialAxis(fields, primary.id, 'x', base.width),
      ],
      sampleType: base.sampleType,
      components: [{ id: 'counts', kind: 'intensity' }],
      metadata,
      capabilities: {
        regionReads: true,
        resolutionLevels: false,
        planeReads: { kind: 'any-axis-pair' },
        seriesReads: { kind: 'any-axis' },
      },
    })
    const dataset = new Hdf5ScientificDataset(
      frameStorage(parts),
      [id],
      base.datatype,
      descriptor,
      268_435_456,
    )
    return await arrayDocument(
      context,
      eigerReaderDescriptor,
      [{ id, name: description, dataset, resources }],
      metadata,
      close,
    )
  } catch (error) {
    close()
    throw error
  }
}

export const createEigerReader = ({
  segment,
}: Readonly<EigerReaderOptions> = {}): ScientificReader => {
  if (segment !== undefined && (!Number.isSafeInteger(segment) || segment < 1))
    throw invalidInput('EIGER segment must be a positive integer')
  return Object.freeze({
    descriptor: eigerReaderDescriptor,
    async probe(context: Readonly<ScientificOpenContext>) {
      const { extensions, mediaTypes } = eigerReaderDescriptor
      const { primary } = context
      if (
        !resourceHasHint(primary, extensions, mediaTypes) ||
        (await probeHdf5Signature(primary.source, context)) === undefined
      )
        return { confidence: 0 }
      const header = new TextDecoder().decode(await primary.source.read(0, 16384, context))
      const matches =
        header.includes('NXentry') && header.includes('NXdetector') && eigerMarker.test(header)
      return { confidence: matches ? 0.96 : 0 }
    },
    open(context: Readonly<ScientificOpenContext>) {
      return openRun(context, segment)
    },
  })
}

export const eigerReader = createEigerReader()
