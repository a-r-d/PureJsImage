import { invalidInput } from '../../errors.ts'
import { inspectSegy, probeSegy, segyTraceSource } from '../formats/segy.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { createContiguousArrayDataset } from './interchange-shared.ts'
import { microscopyLimits } from './microscopy-shared.ts'
import { resourceHasHint, singleDatasetDocument } from './shared.ts'

export const segyReaderDescriptor = Object.freeze({
  id: 'purejsimage/segy',
  version: '1.0.0',
  format: 'SEG-Y',
  extensions: Object.freeze(['segy', 'sgy']),
  mediaTypes: Object.freeze(['application/x-segy']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'single', axes: 'ranked' }),
})

export interface SegyReaderOptions {
  /** Require an unambiguous inline/crossline grid by default. Use trace-order for a known 2D section. */
  readonly geometry?: 'grid' | 'trace-order'
}

export const createSegyReader = (options: Readonly<SegyReaderOptions> = {}): ScientificReader => {
  const geometry = options.geometry ?? 'grid'
  if (geometry !== 'grid' && geometry !== 'trace-order')
    throw invalidInput('SEG-Y geometry must be grid or trace-order')
  const descriptor =
    geometry === 'grid'
      ? segyReaderDescriptor
      : Object.freeze({
          ...segyReaderDescriptor,
          version: `${segyReaderDescriptor.version}+trace-order`,
          capabilities: Object.freeze({ ...segyReaderDescriptor.capabilities, geometry }),
        })
  return Object.freeze({
    descriptor,
    async probe(context: Readonly<ScientificOpenContext>) {
      if (!resourceHasHint(context.primary, descriptor.extensions, descriptor.mediaTypes))
        return { confidence: 0 }
      return { confidence: (await probeSegy(context)) ? 0.94 : 0 }
    },
    async open(context: Readonly<ScientificOpenContext>) {
      const scan = await inspectSegy(context, geometry)
      const { axes, metadata, traces } = scan
      const { logical, stride } = segyTraceSource(context.primary.source, scan)
      const grid = geometry === 'grid'
      const dataset = createContiguousArrayDataset({
        source: logical,
        dataOffset: 0,
        sourceSampleType: metadata.sampleType,
        sourceLittleEndian: metadata.formatCode !== 1 && metadata.little,
        axes,
        axisStrides: grid ? [1, stride, stride * (axes[1]?.length ?? 1)] : [1, stride],
        planePairs: grid
          ? [
              ['sample', 'crossline'],
              ['sample', 'inline'],
            ]
          : [['sample', 'trace']],
        components: [{ id: 'amplitude', kind: 'scalar' }],
        limits: microscopyLimits,
        metadata: { segy: metadata },
      })
      return singleDatasetDocument({
        context,
        reader: descriptor,
        dataset,
        datasetId: 'seismic',
        metadata: { segy: { ...metadata, traces } },
      })
    },
  })
}
export const segyReader = createSegyReader()
