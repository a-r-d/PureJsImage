import { dsn6Reader } from '../../../src/scientific/readers/dsn6.ts'
import type { Reference } from './reference.ts'

const maps =
  'https://raw.githubusercontent.com/nglviewer/ngl/0db88033650614103be761f151efc923b66e977e/data'

// Last Z section, through both X and Y block boundaries, ending at the
// last real voxel. The BRIX and DSN6 headers quantize Prod differently.
const last = {
  displayAxes: ['x', 'y'],
  fixedIndices: [{ axisId: 'z', index: 110 }],
  x: 79,
  y: 87,
  width: 6,
  height: 3,
} as const

export const crystals: readonly Reference[] = [
  {
    folder: 'dsn6',
    files: [
      {
        name: '3str-2fofc.dsn6',
        url: `${maps}/3str-2fofc.dsn6`,
        sha256: '37c5b8ec4343a0fd9e5a2134d736a0a26bca683d7f434900ee739b159cb6dfb5',
      },
    ],
    reader: dsn6Reader,
    dataset: 'field',
    oracle:
      'NumPy swapped 16-bit pairs and transposed the six block and within-block dimensions, then applied (byte - 34) / 44.07.',
    selection: last,
    sampleType: 'float64',
    expected: 'cea69519067fc58b834e7e4b7e0e181bf102ed6ab8bc22fc59d3eb464b098e44',
  },
  {
    folder: 'dsn6',
    files: [
      {
        name: '3str-2fofc.brix',
        url: `${maps}/3str-2fofc.brix`,
        sha256: '2005ff016d7a44154b79d8cded1ffc5742c8ef876b4cb2693dc9830862372441',
      },
    ],
    reader: dsn6Reader,
    dataset: 'field',
    oracle:
      'NumPy reshaped the byte array to (14,12,11,8,8,8), transposed axes to (0,3,1,4,2,5) and applied (byte - 34) / 44.07516.',
    selection: last,
    sampleType: 'float64',
    expected: '531cf5682312de30da3fca66489cd959403eb0948da2be3725a635363176cdd2',
  },
]
