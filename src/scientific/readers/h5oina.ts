import { invalidInput } from '../../errors.ts'
import { normalizeScientificDatasetDescriptor, type ScientificAxisDescriptor } from '../dataset.ts'
import { oxfordData, oxfordSize, oxfordStorage, readOxfordGrid } from '../formats/h5oina.ts'
import { probeHdf5Signature } from '../formats/hdf5.ts'
import { Hdf5ScientificDataset, hdf5SampleType } from '../formats/hdf5-raster.ts'
import { openHdf5Document } from '../formats/hdf5-reader.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { scientificResourceHints } from './shared.ts'

export const h5oinaReaderDescriptor = Object.freeze({
  id: 'purejsimage/h5oina',
  version: '1.0.0',
  format: 'Oxford H5OINA',
  extensions: Object.freeze(['h5oina']),
  mediaTypes: Object.freeze(['application/x-hdf5']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'multiple', axes: 'ranked' }),
})

const fields = [
  ['Processed Patterns', 'uint8'],
  ['Unprocessed Patterns', 'int16'],
  ['Phase', 'uint8'],
  ['Euler', 'float32'],
  ['Band Contrast', 'uint8'],
  ['Band Slope', 'uint8'],
  ['Bands', 'uint8'],
  ['Error', 'uint8'],
  ['Pattern Quality', 'float32'],
  ['Mean Angular Deviation', 'float32'],
] as const

export const h5oinaReader: ScientificReader = Object.freeze({
  descriptor: h5oinaReaderDescriptor,
  async probe(context: Readonly<ScientificOpenContext>) {
    // The MIME type is shared by all HDF5 dialects.
    if (scientificResourceHints(context.primary).extension !== 'h5oina') return { confidence: 0 }
    return {
      confidence:
        (await probeHdf5Signature(context.primary.source, context)) === undefined ? 0 : 0.95,
    }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    return openHdf5Document(context, h5oinaReaderDescriptor, async (file, options) => {
      const grid = await readOxfordGrid(file, context.primary.id, options)
      const entries = []
      for (const [name, expected] of fields) {
        const path = oxfordData + name
        const object = await file.get(path, options)
        if (!object) continue
        if (object.kind !== 'dataset') throw invalidInput(`Missing H5OINA ${name} dataset`)
        const { datatype, dataspace } = object.metadata
        const sampleType = hdf5SampleType(datatype)
        const [points, rows, cols] = dataspace.dimensions
        if (points !== grid.size || sampleType !== expected)
          throw invalidInput(`Invalid H5OINA ${name} type or map length`)
        const axes: ScientificAxisDescriptor[] = [grid.y, grid.x]
        const pattern = name === 'Processed Patterns' || name === 'Unprocessed Patterns'
        if (pattern) {
          const height = await oxfordSize(file, 'Pattern Height', options)
          const width = await oxfordSize(file, 'Pattern Width', options)
          if (dataspace.rank !== 3 || rows !== height || cols !== width)
            throw invalidInput(`Invalid H5OINA ${name} dimensions`)
          axes.push(
            { id: 'patternY', kind: 'index', length: height, coordinates: { type: 'index' } },
            { id: 'patternX', kind: 'index', length: width, coordinates: { type: 'index' } },
          )
        } else if (name === 'Euler') {
          if (dataspace.rank !== 2 || rows !== 3)
            throw invalidInput('Expected three H5OINA Euler angles')
          axes.push({
            id: 'euler',
            kind: 'channel',
            length: 3,
            coordinates: { type: 'labels', values: ['φ1', 'Φ', 'φ2'] },
          })
        } else if (dataspace.elementCount !== points || dataspace.rank > 2)
          throw invalidInput(`Invalid H5OINA ${name} map`)
        const descriptor = normalizeScientificDatasetDescriptor({
          schemaVersion: 1,
          axes,
          sampleType,
          components: [
            {
              id: 'value',
              name,
              kind: pattern ? 'intensity' : 'scalar',
              ...(name === 'Euler' || name === 'Mean Angular Deviation' ? { unit: 'rad' } : {}),
            },
          ],
          metadata: {
            h5oina: {
              manufacturer: grid.manufacturer,
              version: grid.version,
              path,
              ...(pattern
                ? { pattern: name === 'Processed Patterns' ? 'processed' : 'unprocessed' }
                : {}),
              ...(name === 'Euler' ? { convention: 'Bunge ZXZ' } : {}),
            },
          },
          capabilities: {
            regionReads: true,
            resolutionLevels: false,
            planeReads: {
              kind: 'ordered-axis-pairs',
              pairs: pattern ? [['patternX', 'patternY']] : [['x', 'y']],
            },
            seriesReads: pattern
              ? { kind: 'axes', axes: ['patternX', 'patternY'] }
              : { kind: 'any-axis' },
          },
        })
        const dataset = new Hdf5ScientificDataset(
          oxfordStorage(file, grid, dataspace.rank),
          [path],
          datatype,
          descriptor,
          268_435_456,
        )
        entries.push({ id: path, name, dataset })
      }
      return entries
    })
  },
})
