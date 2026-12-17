import { createIsis3Reader, isis3Reader } from '../../../src/scientific/readers/isis3.ts'
import { createPds3Reader, pds3Reader } from '../../../src/scientific/readers/pds3.ts'
import { vicarReader } from '../../../src/scientific/readers/vicar.ts'
import type { Reference } from './reference.ts'

const gdal =
  'https://raw.githubusercontent.com/OSGeo/gdal/abba0d25343dbd36a59d1d4749d37449486de122/autotest/gdrivers/data/'
const lola =
  'https://pds-geosciences.wustl.edu/lro/lro-l-lola-3-rdr-v1/lrolol_1xxx/data/lola_gdr/cylindrical/img/'

export const planetary: readonly Reference[] = [
  {
    folder: 'pds3',
    files: [
      {
        name: 'ldem_4.lbl',
        url: `${lola}ldem_4.lbl`,
        sha256: 'b5a197b4d417e3b5e0e84f8fe15f9a1d2203b8eb5d7213236c0ffbc86e940cc6',
      },
      {
        name: 'LDEM_4.IMG',
        url: `${lola}ldem_4.img`,
        sha256: 'c04632eba6449af49e3108ed7c25b3b1c450600abd3690df4fc815853a1af476',
      },
    ],
    reader: createPds3Reader({ values: 'physical' }),
    dataset: 'image',
    oracle:
      'Save the LRO LOLA payload as LDEM_4.IMG to match the case-sensitive pointer. GDAL 3.10.3 PDS ReadAsArray(739,301,3,2) × GetScale() + GetOffset() yields planetary radius in metres.',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 739, y: 301, width: 3, height: 2 },
    sampleType: 'float64',
    expected: [1741128.5, 1741239.5, 1742604, 1741833.5, 1741768, 1742593],
  },
  {
    folder: 'pds3',
    files: [
      {
        name: 'pds_3355.lbl',
        url: `${gdal}pds/pds_3355.lbl`,
        sha256: 'dd067b115d4b7748350e3f37bc6e77b616328053adf8154540d937653b1dc009',
      },
      {
        name: 'small.raw',
        url: `${gdal}pds/small.raw`,
        sha256: 'e6b423bc8e243ffe2b37d4c8213ad70f4ae19c25757175ec9f2aa1290f97f6c4',
      },
    ],
    reader: pds3Reader,
    dataset: 'image',
    oracle:
      'GDAL 3.10.3 PDS ReadAsArray(4,6,3,2) on the detached image with a three-byte prefix on every line.',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 4, y: 6, width: 3, height: 2 },
    sampleType: 'uint8',
    expected: [115, 132, 132, 132, 99, 107],
  },

  {
    folder: 'vicar',
    files: [
      {
        name: 'navcam.vic',
        url: 'https://pds-imaging.jpl.nasa.gov/data/mars2020/mars2020_navcam_ops_calibrated/data/sol/00002/ids/rdr/ncam/NAFC0002_0667129561_000RASLN0010052AUT_04096_0A02I3J02.IMG',
        sha256: '97a27c4eeb89f332cdfa99888ab762354e279d94a2023a81e387e31153f1211a',
      },
    ],
    reader: vicarReader,
    dataset: 'image',
    oracle:
      'Save the embedded VICAR image with tail -c +25601 NAFC*.IMG > navcam.vic. The original IMG has SHA-256 62e1d1e92b96497c7acbd7f6cea462907d1a5f6d1b7fd5e769082badb4ad2c9f. GDAL 3.10.3 VICAR GetRasterBand(3).ReadAsArray(531,429,3,2) on Perseverance Navcam.',
    selection: {
      displayAxes: ['x', 'y'],
      fixedIndices: [{ axisId: 'band', index: 2 }],
      x: 531,
      y: 429,
      width: 3,
      height: 2,
    },
    sampleType: 'int16',
    expected: [627, 1020, 3745, 722, 879, 3262],
  },
  {
    folder: 'vicar',
    files: [
      {
        name: 'vicar_float32_bip.vic',
        url: `${gdal}vicar/vicar_float32_bip.vic`,
        sha256: '7b6b8629bedf07b466c33418fac561763b5e4fc4ceae28a50cf42ea3c4a398c5',
      },
    ],
    reader: vicarReader,
    dataset: 'image',
    oracle:
      'GDAL 3.10.3 VICAR GetRasterBand(2).ReadAsArray(1,1,3,2) on the two-band pixel-interleaved file with an end label.',
    selection: {
      displayAxes: ['x', 'y'],
      fixedIndices: [{ axisId: 'band', index: 1 }],
      x: 1,
      y: 1,
      width: 3,
      height: 2,
    },
    sampleType: 'float32',
    expected: [111.5, 112, 112.5, 121.5, 122, 122.5],
  },

  {
    folder: 'isis3',
    files: [
      {
        name: 'isis3_unit_test.cub',
        url: `${gdal}isis3/isis3_unit_test.cub`,
        sha256: 'd74d78d722cb2ed8106aaa981e7c91fddf32fd72b57a5b25b4797b29b99f7456',
      },
    ],
    reader: createIsis3Reader({ values: 'physical' }),
    dataset: 'image',
    oracle:
      'GDAL 3.10.3 ISIS3 ReadAsArray(126,18,4,2) × GetScale() + GetOffset() on the Mars HiRISE crop, straddling the 128-sample tile boundary.',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 126, y: 18, width: 4, height: 2 },
    sampleType: 'float64',
    expected: [
      751.1948595065332, 745.4433675728951, 702.1821456372745, 708.9338970376311, 751.1948595065332,
      738.6916161725385, 680.9266319694834, 684.6776049696819,
    ],
    tolerance: 1e-10,
  },
  {
    folder: 'isis3',
    files: [
      {
        name: 'isis3_detached.lbl',
        url: `${gdal}isis3/isis3_detached.lbl`,
        sha256: '5e31961ed5043af4422985f3e84684bc56b5425e8e7e69605705fd617a70176d',
      },
      {
        name: 'isis3_detached.cub',
        url: `${gdal}isis3/isis3_detached.cub`,
        sha256: '464f5bb891e6f5bd6817ada403d04da3025a2a6e17376f50ced12730a52d6fe2',
      },
    ],
    reader: isis3Reader,
    dataset: 'special',
    oracle:
      'GDAL 3.10.3 ISIS3 GetMaskBand().ReadAsArray(187,0,4,2) == 0. The special pixels in this unsigned byte crop have stored code zero, class 1.',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 187, y: 0, width: 4, height: 2 },
    sampleType: 'uint8',
    expected: [0, 1, 1, 1, 0, 1, 1, 1],
  },
]
