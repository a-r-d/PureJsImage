import { chgcarReader } from '../../../src/scientific/readers/chgcar.ts'
import { openDxReader } from '../../../src/scientific/readers/opendx.ts'
import { xsfReader } from '../../../src/scientific/readers/xsf.ts'
import type { Reference } from './reference.ts'

// Hash each 7 by 5 patch in X-fastest order, retaining the stored field values.
// The checksums for compressed downloads refer to the unpacked input files.
export const fields: readonly Reference[] = [
  {
    folder: 'chgcar',
    files: [
      {
        name: 'CHGCAR.nospin',
        url: 'https://raw.githubusercontent.com/materialsproject/pymatgen/349ab92fdd819c52a5f55a5226ab8dd958fe07af/test-files/io/vasp/outputs/CHGCAR.nospin.gz',
        sha256: 'b58e1fb93dedfa746c3f5d1efe033a0560938b375adddd6ff40ef932a73a3c3a',
      },
    ],
    reader: chgcarReader,
    dataset: 'field',
    oracle:
      'Gunzip to CHGCAR.nospin. NumPy read the first 32³ numbers after the grid counts, reshaped as Z,Y,X. Density integral 0.9999999934509902.',
    selection: {
      displayAxes: ['x', 'y'],
      fixedIndices: [{ axisId: 'z', index: 8 }],
      x: 13,
      y: 22,
      width: 7,
      height: 5,
    },
    sampleType: 'float64',
    expected: 'ed9b38438d9af64caa1b4a67d37acc0c5c6cfcbc10c0a4bfaf6e103175f7406d',
  },
  {
    folder: 'xsf',
    files: [
      {
        name: 'labr3_00001.xsf',
        url: 'https://raw.githubusercontent.com/wannier-developers/wannier90/94ca672d92fe15833e64e4e066e5cb534b94abcf/utility/w90pov/examples/4.LaBr3_1/labr3_00001.xsf.gz',
        sha256: 'fc3e44b82d9656cab6a952d3b54b697577065c2a4f07819be82a7e4eadc85a55',
      },
    ],
    reader: xsfReader,
    dataset: 'UNKNOWN',
    oracle:
      'Gunzip to labr3_00001.xsf. NumPy reshaped the Wannier90 UNKNOWN grid as (72,120,120) in Z,Y,X order, retaining both endpoints.',
    selection: {
      displayAxes: ['x', 'y'],
      fixedIndices: [{ axisId: 'z', index: 34 }],
      x: 54,
      y: 51,
      width: 7,
      height: 5,
    },
    sampleType: 'float64',
    expected: '0649e3aebb0884018c3d80ec3955f81bc5fe3cbea4e3500ec795b2a836f71c55',
  },
  {
    folder: 'opendx',
    files: [
      {
        name: 'freq.dx',
        url: 'https://raw.githubusercontent.com/MDAnalysis/GridDataFormats/313fde264cba425bf682aa71a2273fd9a9a45bcc/examples/extractISOPdb/mdpout_freq_grid.dx',
        sha256: 'e88580125619d836b4bf06be6e2c2a79868f46db3e16cf74700e5b5c655068cc',
      },
    ],
    reader: openDxReader,
    dataset: 'field',
    oracle:
      'Save mdpout_freq_grid.dx as freq.dx. NumPy reshaped the MDpocket values as (78,75,91) in X,Y,Z order, then transposed to Z,Y,X.',
    selection: {
      displayAxes: ['x', 'y'],
      fixedIndices: [{ axisId: 'z', index: 47 }],
      x: 37,
      y: 30,
      width: 7,
      height: 5,
    },
    sampleType: 'float64',
    expected: '6a9d7bbab5637e84cd147f520dd3a4686843d4ff34c3c4c3e881990189a71e49',
  },
]
