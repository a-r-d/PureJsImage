import { mar345Reader } from '../../../src/scientific/readers/mar345.ts'
import { sfrmReader } from '../../../src/scientific/readers/sfrm.ts'
import type { Reference } from './reference.ts'

export const diffraction: readonly Reference[] = [
  {
    folder: 'mar345',
    files: [
      {
        name: 'LaB6_260210.mar3450',
        url: 'https://www.silx.org/pub/pyFAI/testimages/LaB6_260210.mar3450',
        sha256: '157d777bd9d623d34a4b956dc341b3267cde3128b9f04c47f0d7150692facccf',
      },
    ],
    reader: mar345Reader,
    dataset: 'image',
    oracle:
      'FabIO 2026.6.0 fabio.open(path).data[100:103,2039:2044] including the first 999999 saturation and adjacent 65535 samples.',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 2039, y: 100, width: 5, height: 3 },
    sampleType: 'uint32',
    expected: [
      8476, 10672, 16696, 88804, 65535, 8245, 10264, 999999, 999999, 65535, 7917, 8872, 12210,
      999999, 65535,
    ],
  },
  {
    folder: 'mar345',
    files: [
      {
        name: 'Fe3O4_023_101.mar2560',
        url: 'https://www.silx.org/pub/fabio/testimages/Fe3O4_023_101.mar2560',
        sha256: 'ba1b5d9596577e2af4133d0068d62797c51b9e3e82d759b442b47f803c29b054',
      },
    ],
    reader: mar345Reader,
    dataset: 'image',
    oracle:
      'FabIO 2026.6.0 fabio.open(path).data[2856:2859,667:672] on the 3072 by 2560 detector. The last HIGH entry has address 7314590 counting from one.',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 667, y: 2856, width: 5, height: 3 },
    sampleType: 'uint32',
    expected: [101, 107, 93, 36980, 100, 102, 102, 258253, 65535, 108, 101, 99, 157, 95, 104],
  },
  {
    folder: 'sfrm',
    files: [
      {
        name: 'NaCl_10_01_0009.sfrm',
        url: 'https://www.silx.org/pub/fabio/testimages/NaCl_10_01_0009.sfrm',
        sha256: 'ff03fa579c6cabb928cadb9b5f9e55cb3308346f555b6d58a9fb20f20871c37b',
      },
    ],
    reader: sfrmReader,
    dataset: 'image',
    oracle:
      'FabIO 2026.6.0 fabio.open(path).data.astype(">i4").tobytes(). All 262144 signed samples also match the uncompressed vendor export NaCl_10_01_0009_set_to_4-bytes.tiff in the same folder.',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [] },
    sampleType: 'int32',
    expected: '026d0db4e11de43d177977fee4db4981ecd8987aa3045d51404e727a39555cb8',
  },
]
