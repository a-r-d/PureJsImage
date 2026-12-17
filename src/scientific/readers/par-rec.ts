import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded } from '../../errors.ts'
import { readExactly } from '../../source.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificDataset,
} from '../dataset.ts'
import { resolveVolumeCompanion } from '../formats/brain-volume.ts'
import { isParHeader, parHeaderLimit, parsePar } from '../formats/par-rec.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { createContiguousArrayDataset } from './interchange-shared.ts'
import { microscopyLimits } from './microscopy-shared.ts'
import { resourceHasHint, singleDatasetDocument } from './shared.ts'

export const parRecReaderDescriptor = Object.freeze({
  id: 'purejsimage/par-rec',
  version: '1.0.0',
  format: 'Philips PAR + REC',
  extensions: Object.freeze(['par']),
  mediaTypes: Object.freeze(['application/x-philips-par']),
  capabilities: Object.freeze({ resources: 'companion-pair', datasets: 'single', axes: 'ranked' }),
})

export interface ParRecReaderOptions {
  /** Stored pixel values, console display values (DV), or Philips floating-point values (FP). */
  readonly values?: 'raw' | 'dv' | 'fp'
}

export const createParRecReader = (
  options: Readonly<ParRecReaderOptions> = {},
): ScientificReader => {
  const values = options.values ?? 'raw'
  if (values !== 'raw' && values !== 'dv' && values !== 'fp')
    throw invalidInput('Philips PAR values must be raw, dv or fp')
  const descriptor =
    values === 'raw'
      ? parRecReaderDescriptor
      : Object.freeze({
          ...parRecReaderDescriptor,
          version: `${parRecReaderDescriptor.version}+${values}`,
          capabilities: Object.freeze({ ...parRecReaderDescriptor.capabilities, values }),
        })
  return Object.freeze({
    descriptor,
    async probe(context: Readonly<ScientificOpenContext>) {
      const { primary } = context
      if (!resourceHasHint(primary, descriptor.extensions, descriptor.mediaTypes))
        return { confidence: 0 }
      const prefix = await primary.source.read(0, Math.min(primary.source.size, 4096), context)
      return { confidence: isParHeader(new TextDecoder().decode(prefix)) ? 0.98 : 0 }
    },
    async open(context: Readonly<ScientificOpenContext>) {
      const { primary } = context
      throwIfAborted(context.signal)
      if (primary.source.size > parHeaderLimit) throw limitExceeded('PAR header exceeds 8 MiB')
      const header = parsePar(
        await readExactly(primary.source, 0, primary.source.size, context),
        primary.id,
      )
      const { resource } = await resolveVolumeCompanion(
        context,
        '.par',
        ['.REC', '.rec'],
        'Philips REC',
      )
      if (resource.source.size !== header.payloadBytes)
        throw invalidInput('REC payload size disagrees with PAR')
      const { axes, images, sampleType } = header
      const [x, y, z] = axes
      if (!x || !y || !z) throw invalidInput('PAR image axes are missing')
      // DV = PV * RS + RI. FP = DV / (RS * SS).
      const transforms =
        values === 'raw'
          ? undefined
          : images.map(({ rescaleSlope: rs, rescaleIntercept: ri, scaleSlope: ss }) => {
              const scale = values === 'fp' ? 1 / ss : rs
              const offset = values === 'fp' ? ri / (rs * ss) : ri
              if (
                !Number.isFinite(scale) ||
                !Number.isFinite(offset) ||
                (values === 'fp' && !Number.isFinite(rs * ss))
              )
                throw invalidInput('Invalid PAR scaling factors')
              return { scale, offset }
            })
      const metadata = { ...header.metadata, values }
      const components = [{ id: 'value', kind: 'scalar' }] as const
      const description = normalizeScientificDatasetDescriptor({
        schemaVersion: 1,
        axes,
        components,
        sampleType: transforms ? 'float64' : sampleType,
        metadata: { parRec: metadata },
        capabilities: {
          regionReads: true,
          resolutionLevels: false,
          planeReads: { kind: 'ordered-axis-pairs', pairs: [[x.id, y.id]] },
        },
      })
      const dataset: ScientificDataset = {
        descriptor: description,
        async *readPlane(request) {
          const normalized = normalizeScientificPlaneReadRequest(description, request)
          const selected = new Map(
            normalized.fixedIndices.map(({ axisId, index }) => [axisId, index]),
          )
          const slice = selected.get(z.id)
          if (slice === undefined) throw invalidInput('Missing PAR slice')
          const echo = selected.get('echo') ?? 0
          const dynamic = selected.get('dynamic') ?? 0
          const slot = slice + z.length * (echo + metadata.echoTimesMs.length * dynamic)
          const image = images[slot]
          if (!image) throw invalidInput('Unknown PAR image')
          const transform = transforms?.[slot]
          const plane = createContiguousArrayDataset({
            source: resource.source,
            dataOffset: image.recIndex * header.planeBytes,
            sourceSampleType: sampleType,
            sourceLittleEndian: true,
            axes: [x, y],
            components,
            limits: microscopyLimits,
            ...(transform ? { transform } : {}),
          })
          yield* plane.readPlane({ ...normalized, fixedIndices: [] })
        },
      }
      return singleDatasetDocument({
        context,
        reader: descriptor,
        resources: [primary, resource],
        datasetId: 'volume',
        dataset,
        metadata: { parRec: { ...metadata, images } },
      })
    },
  })
}

export const parRecReader = createParRecReader()
