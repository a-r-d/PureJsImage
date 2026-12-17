import { ebspReader } from '../../../src/scientific/readers/ebsp.ts'
import { createEigerReader } from '../../../src/scientific/readers/eiger.ts'
import { h5oinaReader } from '../../../src/scientific/readers/h5oina.ts'
import { minc2Reader } from '../../../src/scientific/readers/minc2.ts'
import { odimH5Reader } from '../../../src/scientific/readers/odim-h5.ts'
import type { Reference } from './reference.ts'

const fabio = 'https://www.silx.org/pub/fabio/testimages/200Hz_0.1dpf_1'
const kamaehu =
  'https://media.githubusercontent.com/media/cljdevitre/Kamaehu_evo_2025/7670d1cb18bff325fb60fcc6793e0581e34037e2/Other_Data/EBSD/Kam_R3/Kam_R3/h5oina/'
const radar =
  'https://raw.githubusercontent.com/openradar/open-radar-data/012b4d52fa65ef778980cfe8ebfdb77b3ab87803/data/'

export const hdf5: readonly Reference[] = [
  {
    folder: 'eiger',
    files: [
      {
        name: '200Hz_0.1dpf_1_master.h5',
        url: `${fabio}_master.h5.bz2`,
        sha256: 'e4d809dbbe939b7811f099643af63f515f2e68a01475e6b97a8e005cccd027ac',
      },
      {
        name: '200Hz_0.1dpf_1_data_000001.h5',
        url: `${fabio}_data_000001.h5.bz2`,
        sha256: 'e20248fa54a882a3e3226df8cb63c08381211bb0b726b40a43a06e9835f8ace6',
      },
    ],
    reader: createEigerReader({ segment: 1 }),
    dataset: 'data_000001',
    oracle:
      'Decompress both FabIO files with bzip2 before hashing. Read frame 49 with libhdf5 H5Dread_chunk. Decode each block with liblz4 and transpose 16 bit planes with NumPy unpackbits and packbits in little bit order. Select [1550:1553, 1510:1515] from the uint16 frame.',
    selection: {
      displayAxes: ['x', 'y'],
      fixedIndices: [{ axisId: 'frame', index: 49 }],
      x: 1510,
      y: 1550,
      width: 5,
      height: 3,
    },
    sampleType: 'uint16',
    expected: [0, 0, 1, 2, 0, 2, 0, 1, 0, 0, 0, 2, 1, 0, 0],
  },
  {
    folder: 'h5oina',
    files: [
      {
        name: 'kamaehu.h5oina',
        url: `${kamaehu}Kam_R3%20R3mount%20L1-FI9%20L1-FI9.h5oina`,
        sha256: '90f6ab1e29188e16b4e1d46f889a423442b53d80671a61df6adb7bba7c486ad6',
      },
    ],
    reader: h5oinaReader,
    dataset: '/1/EBSD/Data/Euler',
    oracle:
      'Save the Kāmāʻehuakanaloa EBSD file as kamaehu.h5oina. Read Euler, X and Y with libhdf5 H5LTread_dataset. Select Euler[np.lexsort((X, Y)), 2].reshape(241, 276)[127:129, 215:218] in radians.',
    selection: {
      displayAxes: ['x', 'y'],
      fixedIndices: [{ axisId: 'euler', index: 2 }],
      x: 215,
      y: 127,
      width: 3,
      height: 2,
    },
    sampleType: 'float32',
    expected: [
      3.0267505645751953, 3.028238296508789, 3.031289577484131, 0, 3.0291223526000977,
      3.0279245376586914,
    ],
  },
  {
    folder: 'ebsp',
    files: [
      {
        name: 'patterns.ebsp',
        url: 'https://raw.githubusercontent.com/pyxem/kikuchipy/4794377ff1a902145b568ef035e902eebe78dd0a/src/kikuchipy/data/oxford_binary/patterns.ebsp',
        sha256: 'a6440b417499ab88659cd9650d9915d48d870941abd9b1ce1a2c859ab3fad20f',
      },
    ],
    reader: ebspReader,
    dataset: 'patterns',
    oracle:
      'Use Python struct.unpack_from("<9Q", data, 8) on the kikuchipy fixture. The first logical slot points to the last physical record at 29152. Skip its 16-byte header and select rows [21:24], columns [32:37] from the 60 × 60 uint8 pattern.',
    selection: {
      displayAxes: ['patternX', 'patternY'],
      fixedIndices: [{ axisId: 'pattern', index: 0 }],
      x: 32,
      y: 21,
      width: 5,
      height: 3,
    },
    sampleType: 'uint8',
    expected: [223, 225, 209, 204, 199, 215, 207, 200, 202, 210, 213, 206, 206, 197, 193],
  },
  {
    folder: 'odim-h5',
    files: [
      {
        name: '71_20181220_060628.pvol.h5',
        url: `${radar}71_20181220_060628.pvol.h5`,
        sha256: '5289ab5efaf5780b1d420633ceead02af329ad9ae55ef34d3759fecc108f26d5',
      },
    ],
    reader: odimH5Reader,
    dataset: '/dataset14/data10/data',
    oracle:
      'Read the fourteenth Australian radar sweep with libhdf5 H5LTread_dataset. Select raw DBZH_CLEAN codes at rays [35:37] and bins [85:91] in storage order.',
    selection: {
      displayAxes: ['range', 'azimuth'],
      fixedIndices: [],
      x: 85,
      y: 35,
      width: 6,
      height: 2,
    },
    sampleType: 'uint16',
    expected: [775, 765, 780, 805, 800, 775, 735, 730, 765, 780, 785, 790],
  },
  {
    folder: 'minc2',
    files: [
      {
        name: 'minc2_4d.mnc',
        url: 'https://raw.githubusercontent.com/nipy/nibabel/853a7ff435ff3ae353037cd971b43749242e2b1b/nibabel/tests/data/minc2_4d.mnc',
        sha256: 'a942420945d66e98a72fd0bc2e4a5bfd2b5cef6c5f9c9ad286def13a8a35e315',
      },
    ],
    reader: minc2Reader,
    dataset: 'scaled',
    oracle:
      'Read the NiBabel fixture with libhdf5 H5LTread_dataset. In NumPy scale the stored uint8 voxels by the corresponding image-min and image-max tables along time and zspace, with valid range [0,255]. Select [:, 3:6, 7, 9] from the float64 result.',
    selection: {
      displayAxes: ['z', 'time'],
      fixedIndices: [
        { axisId: 'x', index: 9 },
        { axisId: 'y', index: 7 },
      ],
      x: 3,
      y: 0,
      width: 3,
      height: 2,
    },
    sampleType: 'float64',
    tolerance: 1e-14,
    expected: [
      0.49434832756632063, 0.5253364090734334, 0.5537254901960784, 0.9886966551326413,
      1.0506728181468667, 1.1074509803921568,
    ],
  },
]
