import { unsupportedOperation } from '../../errors.ts'
import { normalizeScientificDatasetDescriptor } from '../dataset.ts'
import { probeHdf5Signature } from '../formats/hdf5.ts'
import { Hdf5ScientificDataset, hdf5SampleType } from '../formats/hdf5-raster.ts'
import { openHdf5Document } from '../formats/hdf5-reader.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { instrument } from './instrument-array.ts'
import { indexAxis } from './microscopy-shared.ts'
import { resourceHasHint } from './shared.ts'

export const datxReaderDescriptor = instrument('datx', 'Zygo DATX', ['datx'])
export const datxReader: ScientificReader = Object.freeze({
  descriptor: datxReaderDescriptor,
  async probe(context: Readonly<ScientificOpenContext>) {
    const { primary } = context
    return {
      confidence:
        resourceHasHint(
          primary,
          datxReaderDescriptor.extensions,
          datxReaderDescriptor.mediaTypes,
        ) && (await probeHdf5Signature(primary.source, context)) !== undefined
          ? 0.97
          : 0,
    }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    return openHdf5Document(context, datxReaderDescriptor, async (file, options) => {
      const links = await file.list('/Data/Surface', options)
      const link = links[0]
      if (links.length !== 1 || link?.kind !== 'hard' || !/^\{[\da-f-]{36}\}$/iu.test(link.name))
        throw unsupportedOperation('Expected one Zygo DATX surface')
      const path = `/Data/Surface/${link.name}`
      const obj = await file.get(path, options)
      if (obj?.kind !== 'dataset') throw unsupportedOperation('Missing Zygo DATX surface')
      const { datatype, dataspace } = obj.metadata
      const [height, width] = dataspace.dimensions
      if (!width || !height || dataspace.rank !== 2 || hdf5SampleType(datatype) !== 'float64')
        throw unsupportedOperation('Expected a double precision DATX height map')
      const descriptor = normalizeScientificDatasetDescriptor({
        schemaVersion: 1,
        axes: [indexAxis('y', height, 'space'), indexAxis('x', width, 'space')],
        sampleType: 'float64',
        components: [{ id: 'height', kind: 'scalar' }],
        metadata: {},
        capabilities: {
          regionReads: true,
          resolutionLevels: false,
          planeReads: { kind: 'any-axis-pair' },
          seriesReads: { kind: 'any-axis' },
        },
      })
      return [
        {
          id: 'height',
          name: 'Stored surface',
          dataset: new Hdf5ScientificDataset(file, [path], datatype, descriptor, 67108864),
        },
      ]
    })
  },
})
