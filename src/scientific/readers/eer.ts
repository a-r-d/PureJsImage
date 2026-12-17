import { isTiff } from '../../codecs/tiff-signature.ts'
import { invalidInput } from '../../errors.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificDataset,
} from '../dataset.ts'
import { openEerFrames, probeEer } from '../formats/eer.ts'
import { readEerGroup } from '../formats/eer-events.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { resourceHasHint, singleDatasetDocument } from './shared.ts'

export const eerReaderDescriptor = Object.freeze({
  id: 'purejsimage/eer',
  version: '1.0.0',
  format: 'Cryo-EM EER',
  extensions: Object.freeze(['eer']),
  mediaTypes: Object.freeze(['application/x-eer']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'single', axes: 'ranked' }),
})

export interface EerReaderOptions {
  /** Consecutive source frames per output plane. Keep the final partial group. */
  readonly framesPerGroup?: number
  /** Number of output cells per detector pixel along each axis. Defaults to 1. */
  readonly superResolution?: 1 | 2 | 4
}

export const createEerReader = (options: Readonly<EerReaderOptions> = {}): ScientificReader => {
  const framesPerGroup = options.framesPerGroup ?? 1
  const superResolution = options.superResolution ?? 1
  if (!Number.isSafeInteger(framesPerGroup) || framesPerGroup < 1 || framesPerGroup > 4096)
    throw invalidInput('EER framesPerGroup must be an integer from 1 through 4096')
  if (superResolution !== 1 && superResolution !== 2 && superResolution !== 4)
    throw invalidInput('EER superResolution must be 1, 2 or 4')
  // Analysis caches must distinguish different group sizes and detector grids.
  const reader =
    framesPerGroup === 1 && superResolution === 1
      ? eerReaderDescriptor
      : Object.freeze({
          ...eerReaderDescriptor,
          version: `${eerReaderDescriptor.version}+frames.${framesPerGroup}.scale.${superResolution}`,
        })
  return Object.freeze({
    descriptor: reader,
    matchesHeader: isTiff,
    async probe(context: Readonly<ScientificOpenContext>) {
      const { primary } = context
      if (!resourceHasHint(primary, reader.extensions, reader.mediaTypes)) return { confidence: 0 }
      return { confidence: (await probeEer(primary.source, context)) ? 1 : 0 }
    },
    async open(context: Readonly<ScientificOpenContext>) {
      const { source } = context.primary
      const { width, height, orientation, frames } = await openEerFrames(
        source,
        context.signal ? { signal: context.signal } : {},
      )
      const groups = Math.ceil(frames.length / framesPerGroup)
      const metadata = {
        compression: 65001,
        orientation,
        frameCount: frames.length,
        detectorWidth: width,
        detectorHeight: height,
        framesPerGroup,
        superResolution,
        lastGroupFrameCount: frames.length - (groups - 1) * framesPerGroup,
      }
      const descriptor = normalizeScientificDatasetDescriptor({
        schemaVersion: 1,
        axes: [
          {
            id: 'group',
            kind: 'index',
            length: groups,
            unit: 'frame',
            coordinates: { type: 'linear', origin: 0, step: framesPerGroup },
          },
          {
            id: 'y',
            kind: 'space',
            length: height * superResolution,
            coordinates: { type: 'index' },
          },
          {
            id: 'x',
            kind: 'space',
            length: width * superResolution,
            coordinates: { type: 'index' },
          },
        ],
        sampleType: 'uint16',
        components: [{ id: 'electrons', name: 'Electron count', kind: 'scalar', unit: 'electron' }],
        metadata: { eer: metadata },
        capabilities: {
          regionReads: true,
          resolutionLevels: false,
          planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
        },
      })
      const dataset: ScientificDataset = {
        descriptor,
        readPlane(request) {
          const selected = normalizeScientificPlaneReadRequest(descriptor, request)
          const group = selected.fixedIndices[0]?.index
          if (group === undefined) throw invalidInput('Missing EER frame group')
          const start = group * framesPerGroup
          return readEerGroup(
            source,
            frames.slice(start, start + framesPerGroup),
            width,
            superResolution,
            selected,
          )
        },
      }
      return singleDatasetDocument({
        context,
        reader,
        metadata,
        dataset,
        datasetId: 'events',
        datasetName: 'Electron counts',
      })
    },
  })
}

export const eerReader = createEerReader()
