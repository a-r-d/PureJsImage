import { gwyReader } from '../../../src/scientific/readers/gwy.ts'
import { nanoscopeReader } from '../../../src/scientific/readers/nanoscope.ts'
import type { Reference } from './reference.ts'

const maskedSession = {
  name: 'gwy-1.gwy',
  url: 'https://raw.githubusercontent.com/ContactEngineering/SurfaceTopography/e16bb6b587fa7983cb8c62a4c22a3f2d38980fcf/test/file_format_examples/gwy-1.gwy',
  sha256: '5d7109a4f9b742009c299f466378d65089d48a01e3f66d6310392fdeac6b5b0e',
}

export const surfaces: readonly Reference[] = [
  {
    folder: 'nanoscope',
    files: [
      {
        name: 'old_bruker.004',
        url: 'https://raw.githubusercontent.com/AFM-SPM/TopoStats/1a298e48bcfb7c06555652bef310fe030b584147/tests/resources/old_bruker.004',
        sha256: 'f6c4d5f7e6abfa64c2b793b5c450c3387a518f693c3afbed31570996f209b591',
      },
    ],
    reader: nanoscopeReader,
    dataset: 'channel/0',
    oracle:
      'NumPy 2.3.5 and od. A NanoScope 5.31 trace has 256 × 256 little-endian signed 16-bit words at byte 40960. Preserve the stored counts and row order.',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 239, y: 249, width: 3, height: 2 },
    sampleType: 'int16',
    expected: [-1293, -1631, -1977, -1093, -1399, -1747],
  },
  {
    folder: 'nanoscope',
    files: [
      {
        name: '(M8-L33)3_2x2.spm',
        url: 'https://conservancy.umn.edu/server/api/core/bitstreams/373ba87c-d5c0-4225-b158-4c3ebc8c7edf/content',
        sha256: '3c5e4280aeada84ad3f27ababaf25bcf2e7a1c05355729959d3f69189137b111',
      },
    ],
    reader: nanoscopeReader,
    dataset: 'channel/7',
    oracle:
      'Extract this file from the AFM local directory of the University of Minnesota ZIP. NumPy 2.3.5 and od read the final 512 × 512 deflection trace at byte 7420992 as little-endian signed 32-bit words. The writer sign-extends every 16-bit sample.',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 495, y: 505, width: 3, height: 2 },
    sampleType: 'int32',
    expected: [-3724, -3557, -3182, -3688, -3116, -3580],
  },
  {
    folder: 'nanoscope',
    files: [
      {
        name: 'plasmids.spm',
        url: 'https://raw.githubusercontent.com/AFM-SPM/TopoStats/1a298e48bcfb7c06555652bef310fe030b584147/tests/resources/plasmids.spm',
        sha256: '628da14982bed8d5fca9742c3a4b93650f0d9254b1f5dca476350a655b60f1b6',
      },
    ],
    reader: nanoscopeReader,
    dataset: 'channel/7',
    oracle:
      'NumPy 2.3.5 and od. Read the last Height retrace at byte 7420992 as 512 × 512 little-endian signed 32-bit words without applying a height conversion.',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 495, y: 505, width: 3, height: 2 },
    sampleType: 'int32',
    expected: [-152646275, -151934991, -152447304, -152302915, -152209963, -152529666],
  },
  {
    folder: 'gwy',
    files: [
      {
        name: 'samples.gwy',
        url: 'https://gwyddion.net/download/data-samples/2/samples.gwy',
        sha256: 'eb23c79ba471c91c6edb263c73d6d40a87075d9d144900338423ab5db040cf3a',
      },
    ],
    reader: gwyReader,
    dataset: 'field/1',
    oracle:
      'NumPy 2.3.5. Read 300 × 300 little-endian float64 values at byte 210 in the separate chip.gwy from Gwyddion sample set 1. Every value also matches the chip.gsf export after rounding to float32.',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 81, y: 63, width: 3, height: 2 },
    sampleType: 'float64',
    expected: [
      1.590732e-5, 1.5909380000000003e-5, 1.5912264e-5, 1.5908968000000002e-5,
      1.5917208000000003e-5, 1.5929156e-5,
    ],
  },
  {
    folder: 'gwy',
    files: [maskedSession],
    reader: gwyReader,
    dataset: 'mask/0',
    oracle:
      'NumPy 2.3.5. The 640 × 480 mask at byte 2458244 has 116 marked float64 pixels. This crop crosses an asymmetric edge.',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 90, y: 433, width: 4, height: 3 },
    sampleType: 'float64',
    expected: [0, 0, 0, 0, 1, 1, 1, 0, 1, 1, 1, 1],
  },
  {
    folder: 'gwy',
    files: [maskedSession],
    reader: gwyReader,
    dataset: 'field/2',
    oracle:
      'NumPy 2.3.5. Read the third 640 × 480 image as little-endian float64 at byte 7374444 after the mask and the second channel.',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 528, y: 437, width: 3, height: 2 },
    sampleType: 'float64',
    expected: [104, 106, 110, 106, 109, 113],
  },
]
