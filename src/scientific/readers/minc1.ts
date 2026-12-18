import { unsupportedOperation } from '../../errors.ts'
import {
  netCdfAttributeNumbers,
  netCdfAttributeString,
  openNetCdfClassic,
} from '../../netcdf/classic.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { instrument } from './instrument-array.ts'
import { createContiguousArrayDataset } from './interchange-shared.ts'
import { indexAxis, microscopyLimits } from './microscopy-shared.ts'
import { resourceHasHint, singleDatasetDocument } from './shared.ts'

export const minc1ReaderDescriptor = instrument('minc1', 'MINC1 stored voxels', ['mnc', 'mnc1'])
const matchesHeader = (b: Uint8Array) =>
  b[0] === 67 && b[1] === 68 && b[2] === 70 && (b[3] === 1 || b[3] === 2)
export const minc1Reader: ScientificReader = Object.freeze({
  descriptor: minc1ReaderDescriptor,
  matchesHeader,
  async probe(context: Readonly<ScientificOpenContext>) {
    const { primary } = context
    if (
      !resourceHasHint(primary, minc1ReaderDescriptor.extensions, minc1ReaderDescriptor.mediaTypes)
    )
      return { confidence: 0 }
    const prefix = await primary.source.read(0, 4096, context)
    return {
      confidence:
        matchesHeader(prefix) && new TextDecoder().decode(prefix).includes('MINC standard variable')
          ? 0.97
          : 0,
    }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    const source = context.primary.source
    const file = await openNetCdfClassic(source, context)
    const image = file.variables.find((v) => v.name === 'image')
    if (
      !image ||
      image.record ||
      image.type !== 'byte' ||
      netCdfAttributeString(image.attributes, 'signtype') !== 'unsigned' ||
      netCdfAttributeString(image.attributes, 'varid') !== 'MINC standard variable'
    )
      throw unsupportedOperation('Expected a fixed unsigned byte MINC1 image')
    const order = image.dimensions.map((d) => d.name).join(',')
    if (
      (order !== 'zspace,yspace,xspace' && order !== 'time,zspace,yspace,xspace') ||
      order !== netCdfAttributeString(image.attributes, 'dimorder')
    )
      throw unsupportedOperation('Unsupported MINC1 dimension order')
    const axes = image.dimensions
      .slice()
      .reverse()
      .map((d) => {
        const attrs = file.variables.find((v) => v.name === d.name)?.attributes ?? []
        const axis = indexAxis(
          d.name.replace(/space$/, ''),
          d.length,
          d.name === 'time' ? 'time' : 'space',
        )
        const origin = netCdfAttributeNumbers(attrs, 'start')?.[0]
        const step = netCdfAttributeNumbers(attrs, 'step')?.[0]
        const unit = netCdfAttributeString(attrs, 'units')
        return origin !== undefined &&
          step &&
          netCdfAttributeString(attrs, 'spacing') === 'regular__'
          ? {
              ...axis,
              ...(unit ? { unit } : {}),
              coordinates: { type: 'linear' as const, origin, step },
            }
          : axis
      })
    const dataset = createContiguousArrayDataset({
      source,
      dataOffset: image.dataOffset,
      sourceSampleType: 'uint8',
      sourceLittleEndian: false,
      axes,
      components: [{ id: 'stored', kind: 'scalar' }],
      limits: microscopyLimits,
    })
    return singleDatasetDocument({
      context,
      reader: minc1ReaderDescriptor,
      datasetId: 'image',
      datasetName: 'Stored voxels',
      dataset,
      metadata: {},
    })
  },
})
