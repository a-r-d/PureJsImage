import { createImzmlReader, imzmlReader } from '../../../src/scientific/readers/imzml.ts'
import { createPtuReader } from '../../../src/scientific/readers/ptu.ts'
import { createSdtReader } from '../../../src/scientific/readers/sdt.ts'
import { veloxEmdReader } from '../../../src/scientific/readers/velox-emd.ts'
import type { Reference } from './reference.ts'

const superXG23: Reference = {
  folder: 'velox-stream',
  files: [
    {
      name: 'velox-v11-spectrum-image.emd',
      url: 'https://raw.githubusercontent.com/hyperspy/rosettasciio/bc254db14cd7d4d23169b11aeb622a0a7eac1fbe/rsciio/tests/data/emd/velox_emd_version11.zip',
      sha256: '511e2983038542776603ca8bfc7ec8fb95994ab3e723cab7095d4f97d0168f58',
    },
  ],
  reader: veloxEmdReader,
  dataset: 'SpectrumStream/1a00ffb292da4f7a9f81f2a4d6f99aa5',
  oracle:
    'Extract Test SI 16x16 215 kx.emd as velox-v11-spectrum-image.emd. libhdf5 1.14.5 and NumPy 2.3.5, SuperXG23 frame 1. Start at event 6137 and bin channels 25 through 28 by the number of preceding 65535 pixel gates.',
  selection: {
    displayAxes: ['x', 'y'],
    fixedIndices: [{ axisId: 'frame', index: 1 }],
    x: 6,
    y: 7,
    width: 4,
    height: 2,
  },
  reduction: { spectralAxis: 'energy', from: 0, to: 30, reduction: 'sum' },
  sampleType: 'float64',
  expected: [10, 17, 17, 12, 16, 19, 7, 14],
}

export const signals: readonly Reference[] = [
  {
    folder: 'imzml',
    files: [
      {
        name: 'Example_Continuous.imzML',
        url: 'https://raw.githubusercontent.com/pyIMS/pyimzML/d84f61ee5a3242d72c594f5210c611383bd9764a/tests/data/Example_Continuous.imzML',
        sha256: '04237b10d61db093d2c5529f380d676d400383e8cbe55b3fe0e09bb97ae2ea8e',
      },
      {
        name: 'Example_Continuous.ibd',
        url: 'https://raw.githubusercontent.com/pyIMS/pyimzML/d84f61ee5a3242d72c594f5210c611383bd9764a/tests/data/Example_Continuous.ibd',
        sha256: 'e8f2fefb1a0b6947b9ad78c773d20c1381f7728e060010c8d2f174ac414ff099',
      },
    ],
    reader: imzmlReader,
    dataset: 'image',
    oracle:
      'Python 3.12 ElementTree and struct.unpack_from. Sum little-endian float32 intensities at shared m/z indices 635 through 637 in XY raster order.',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 0, y: 0, width: 3, height: 3 },
    reduction: { spectralAxis: 'mz', from: 153, to: 153.1666717529297, reduction: 'sum' },
    sampleType: 'float64',
    expected: '4c4245a06932a38268d8f60e87bfcd695b3074aef1f65ac6a1bbcee918baac8b',
  },
  {
    folder: 'imzml',
    files: [
      {
        name: 'image-centroid.imzML',
        url: 'https://raw.githubusercontent.com/mzmine/mzmine3/142ebc3957fc615e9c55b8c9b422fddbceb768ce/mzmine-community/src/test/resources/rawdatafiles/additional/image-centroid.imzML',
        sha256: 'e3992ca9db13e3fd042792cd6ffe5cbc438097c06bf9ea18841e514cac96f269',
      },
      {
        name: 'image-centroid.ibd',
        url: 'https://raw.githubusercontent.com/mzmine/mzmine3/142ebc3957fc615e9c55b8c9b422fddbceb768ce/mzmine-community/src/test/resources/rawdatafiles/additional/image-centroid.ibd',
        sha256: 'b6de7222d779ee452c7d052eb95552c79e4bcd49d302123064dc0ac28a604f43',
      },
    ],
    reader: createImzmlReader({ massWindow: { from: 500, to: 505, reduction: 'sum' } }),
    dataset: 'ion-sum-500-505',
    oracle:
      'Python 3.12 ElementTree and struct.unpack_from. Pair float64 masses with float32 intensities per processed spectrum and sum the inclusive 500 to 505 m/z range around its maximum.',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 42, y: 14, width: 4, height: 2 },
    sampleType: 'float64',
    expected: [0, 398.8847122192383, 19.59604263305664, 0, 13.519917488098145, 0, 0, 0],
  },
  {
    folder: 'sdt',
    files: [
      {
        name: 'tcspc.sdt',
        url: 'https://raw.githubusercontent.com/phasorpy/phasorpy-data/e3e5dcf4c989a60a7c943dbdf5591f5b2b7221be/tests/tcspc.sdt',
        sha256: '0ff0b25b36cb9a7657112a3b081ff479bcae487ce8100b8756e5780e0957708d',
      },
    ],
    reader: createSdtReader({ timeGate: { fromNs: 0.5, toNs: 2.5 } }),
    dataset: 'gate-0.5-2.5',
    oracle:
      'sdtfile 2026.12.4 SdtFile.blocks[0].asarray(). Sum delay bins 11 through 51 selected by the H coordinates in nanoseconds.',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 64, y: 63, width: 4, height: 2 },
    sampleType: 'uint32',
    expected: [56, 68, 84, 68, 100, 76, 84, 68],
  },
  {
    folder: 'ptu',
    files: [
      {
        name: 'FLIM_testdata.lif.ptu',
        url: 'https://raw.githubusercontent.com/phasorpy/phasorpy-data/e3e5dcf4c989a60a7c943dbdf5591f5b2b7221be/figshare_22336594/FLIM_testdata.lif.ptu',
        sha256: 'c85792b25d0b274f1484e490c99aa19052ab8e48e4e5022aabb1f218cd1123b6',
      },
    ],
    reader: createPtuReader({ timeGate: { fromNs: 0.5, toNs: 2.5 } }),
    dataset: 'gate-0.5-2.5',
    oracle:
      'ptufile 2026.11.18 PtuFile.decode_image with uint32 output. Sum delay bins 6 through 25 across the two middle lines of the PicoHarp T3 frame.',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 510, y: 511, width: 4, height: 2 },
    sampleType: 'uint32',
    expected: [3, 0, 3, 6, 3, 1, 3, 4],
  },
  superXG23,
  {
    ...superXG23,
    dataset: 'SpectrumStream/7eb584acbad04bfc982ad6089188b858',
    oracle:
      'Extract Test SI 16x16 215 kx.emd as velox-v11-spectrum-image.emd. libhdf5 1.14.5 and NumPy 2.3.5, SuperXG21 frame 1. Start at event 7450 and bin channels 25 through 28 by the number of preceding 65535 pixel gates.',
    expected: [15, 17, 10, 13, 15, 13, 22, 14],
  },
]
