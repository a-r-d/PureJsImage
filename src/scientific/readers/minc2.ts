import { invalidInput } from '../../errors.ts'
import { normalizeScientificDatasetDescriptor } from '../dataset.ts'
import { probeHdf5Signature } from '../formats/hdf5.ts'
import { hdf5SampleType, Hdf5ScientificDataset } from '../formats/hdf5-raster.ts'
import { openHdf5Document } from '../formats/hdf5-reader.ts'
import { mincGeometry, mincImage, mincScale, scaledMincImage } from '../formats/minc2.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { resourceHasHint } from './shared.ts'

export const minc2ReaderDescriptor = Object.freeze({
  id: 'purejsimage/minc2',
  version: '1.0.0',
  format: 'MINC2',
  extensions: Object.freeze(['mnc', 'mnc2']),
  mediaTypes: Object.freeze(['application/x-minc']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'multiple', axes: 'ranked' }),
})

export const minc2Reader: ScientificReader = Object.freeze({
  descriptor: minc2ReaderDescriptor,
  async probe(context: Readonly<ScientificOpenContext>) {
    const { primary } = context
    const { extensions, mediaTypes } = minc2ReaderDescriptor
    if (
      !resourceHasHint(primary, extensions, mediaTypes) ||
      (await probeHdf5Signature(primary.source, context)) === undefined
    )
      return { confidence: 0 }
    const prefix = new TextDecoder().decode(await primary.source.read(0, 2048, context))
    return { confidence: prefix.includes('minc-2.0') ? 0.96 : 0 }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    return openHdf5Document(context, minc2ReaderDescriptor, async (file, options) => {
      const image = await file.get(mincImage, options)
      if (image?.kind !== 'dataset') throw invalidInput('Missing MINC2 full-resolution image')
      const { datatype, dataspace } = image.metadata
      const sampleType = hdf5SampleType(datatype)
      const geometry = await mincGeometry(file, dataspace.dimensions, context.primary.id, options)
      const scale =
        datatype.kind === 'integer'
          ? await mincScale(file, geometry, sampleType, options)
          : undefined
      const descriptor = normalizeScientificDatasetDescriptor({
        schemaVersion: 1,
        axes: geometry.axes,
        sampleType,
        components: [{ id: 'value', kind: 'scalar' }],
        metadata: {
          minc2: {
            ...geometry.metadata,
            storedSampleType: sampleType,
            ...(scale
              ? {
                  validRange: [scale.low, scale.high],
                  scaleDimorder: scale.dimorder,
                }
              : {}),
          },
        },
        capabilities: {
          regionReads: true,
          resolutionLevels: false,
          planeReads: { kind: 'any-axis-pair' },
          seriesReads: { kind: 'any-axis' },
        },
      })
      const raw = new Hdf5ScientificDataset(file, [mincImage], datatype, descriptor, 268435456)
      return [
        { id: 'image', name: 'Stored image', dataset: raw },
        ...(scale
          ? [{ id: 'scaled', name: 'Scaled image', dataset: scaledMincImage(raw, scale) }]
          : []),
      ]
    })
  },
})
