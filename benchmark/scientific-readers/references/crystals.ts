import { dsn6Reader } from '../../../src/scientific/readers/dsn6.ts'
import { oirReader } from '../../../src/scientific/readers/oir.ts'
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
  {
    folder: 'oir',
    files: [
      {
        name: 'amy slice z stack_0001.oir',
        url: 'https://downloads.openmicroscopy.org/images/Olympus-OIR/etienne/amy%20slice%20z%20stack_0001.oir',
        sha256: '2c530b25c188baec977147850cf4c71d70da0a9a45d949e44aeeba7d5aa1c94d',
      },
    ],
    reader: oirReader,
    dataset: 'image-0',
    oracle:
      'libtiff scanlines from physical page 31 of the adjacent Bio-Formats .ome.tif export. TiffData identifies time 31 at Z 0, despite the file name.',
    selection: {
      displayAxes: ['x', 'y'],
      fixedIndices: [
        { axisId: 'channel', index: 0 },
        { axisId: 'z', index: 0 },
        { axisId: 'time', index: 31 },
      ],
      x: 150,
      y: 235,
      width: 3,
      height: 4,
    },
    sampleType: 'uint16',
    expected: [15, 53, 52, 45, 37, 54, 34, 40, 40, 36, 40, 33],
  },
  {
    folder: 'oir',
    files: [
      {
        name: 'intervals/1202-interval_30sec_sequence_frame_z stack.oir',
        url: 'https://downloads.openmicroscopy.org/images/Olympus-OIR/imagesc-105684/1202-interval_30sec_sequence_frame_z%20stack.oir',
        sha256: '1f7e18de60233adf8e81128181cc2f4737713e052eb1b5b0573bf30c170a2d62',
      },
    ],
    reader: oirReader,
    dataset: 'image-0',
    oracle:
      'NumPy joined type 4 records in physical order, skipped the two reference images and reshaped to (5,8,2,512,512). The final CH3 crop crosses two fragments.',
    selection: {
      displayAxes: ['x', 'y'],
      fixedIndices: [
        { axisId: 'channel', index: 1 },
        { axisId: 'z', index: 7 },
        { axisId: 'time', index: 4 },
      ],
      x: 170,
      y: 14,
      width: 4,
      height: 3,
    },
    sampleType: 'uint16',
    expected: [1685, 2781, 3782, 2720, 1973, 2749, 2812, 2622, 2550, 2279, 3050, 1646],
  },
]
