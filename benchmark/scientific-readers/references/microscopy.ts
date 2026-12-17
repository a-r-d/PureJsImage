import { lsmReader } from '../../../src/scientific/readers/lsm.ts'
import { mat5Reader } from '../../../src/scientific/readers/mat5.ts'
import { scanImageReader } from '../../../src/scientific/readers/scanimage.ts'
import { vtiReader } from '../../../src/scientific/readers/vti.ts'
import type { Reference } from './reference.ts'

export const microscopy: readonly Reference[] = [
  {
    folder: 'lsm',
    files: [
      {
        name: 'BY2-13722pRepEG14_TLFrap5.lsm',
        url: 'https://raw.githubusercontent.com/mutterer/sample-data/358449c3385d98dd2937073e054622f904ee2f1e/data/confocal/BY2-13722pRepEG14_TLFrap5.lsm',
        sha256: '5b6def9bb6f54eaf3c811687374aeb0d84e312f1f3751bee16f776968017144f',
      },
    ],
    reader: lsmReader,
    dataset: 'image-0',
    oracle:
      'libtiff 4.7.0 TIFFReadEncodedStrip, second detector on the last full page. The three bytes start at offset 7616455.',
    selection: {
      displayAxes: ['x', 'y'],
      fixedIndices: [
        { axisId: 'z', index: 0 },
        { axisId: 'channel', index: 1 },
        { axisId: 'time', index: 14 },
      ],
      x: 1,
      y: 1,
      width: 3,
      height: 1,
    },
    sampleType: 'uint8',
    expected: [49, 50, 49],
  },
  {
    folder: 'lsm',
    files: [
      {
        name: '5AA.lsm',
        url: 'https://raw.githubusercontent.com/phigirard/nuclearFRET/d6feb7c22f797d382fb8d2520496d4dc8998c54e/data/5AA.lsm',
        sha256: '699f57bcbe805ef84b941e653035f5b7a8e8191687a1797819215a104c349fda',
      },
    ],
    reader: lsmReader,
    dataset: 'image-0',
    oracle:
      'libtiff 4.7.0 TIFFReadEncodedStrip, tenth channel labeled 557. Check the little-endian words at offset 20346741.',
    selection: {
      displayAxes: ['x', 'y'],
      fixedIndices: [
        { axisId: 'z', index: 0 },
        { axisId: 'channel', index: 9 },
        { axisId: 'time', index: 0 },
      ],
      x: 1,
      y: 1,
      width: 3,
      height: 1,
    },
    sampleType: 'uint16',
    expected: [300, 487, 166],
  },
  {
    folder: 'scanimage',
    files: [
      {
        name: 'test_file1.tif',
        url: 'https://raw.githubusercontent.com/rhayman/ScanImageTiffIO/54fe8867ac1e49a3bf64ac025eae5b081760487d/tests/data/test_file1.tif',
        sha256: '6ef05606d88cf75c6b48c9d767ecdedcb119d357489badd331e91423d2e615b6',
      },
    ],
    reader: scanImageReader,
    dataset: 'image-0',
    oracle:
      'libtiff 4.7.0 TIFFReadScanline, signed rows 7 and 8 across the first strip boundary of page 8.',
    selection: {
      displayAxes: ['x', 'y'],
      fixedIndices: [
        { axisId: 'z', index: 0 },
        { axisId: 'channel', index: 0 },
        { axisId: 'time', index: 8 },
      ],
      x: 1,
      y: 7,
      width: 3,
      height: 2,
    },
    sampleType: 'int16',
    expected: [261, -465, 277, -969, -970, -956],
  },
  {
    folder: 'mat5',
    files: [
      {
        name: 'test3dmatrix_7.4_GLNX86.mat',
        url: 'https://raw.githubusercontent.com/scipy/scipy/v1.17.0/scipy/io/matlab/tests/data/test3dmatrix_7.4_GLNX86.mat',
        sha256: '4bf49ddecc68ac377cb59e42c43e7f27cbd76df724b0b5b3854418e5bf362fd8',
      },
    ],
    reader: mat5Reader,
    dataset: 'test3dmatrix',
    oracle:
      "SciPy 1.17.0 loadmat(path, mat_dtype=True)['test3dmatrix'][:, :, 3] restores the double class of a zlib-compressed byte array.",
    selection: {
      displayAxes: ['column', 'row'],
      fixedIndices: [{ axisId: 'dim3', index: 3 }],
      width: 3,
      height: 2,
    },
    sampleType: 'float64',
    expected: [19, 21, 23, 20, 22, 24],
  },
  {
    folder: 'vti',
    files: [
      {
        name: 'frog_tissues.vti',
        url: 'https://raw.githubusercontent.com/pyvista/pyvista/025023c40f7be4cec4dc47882ee467525d127a66/pyvista/examples/frog_tissues.vti',
        sha256: '844e3e324548fcebab4e14fa30be1400d34fafa7a0a14030b643b38db89da66c',
      },
    ],
    reader: vtiReader,
    dataset: 'point/MetaImage',
    oracle:
      'VTK 9.3.1 vtkXMLImageDataReader. Reshape the point scalars to (136, 470, 500) in C order and select [68, 229:231, 136:140].',
    selection: {
      displayAxes: ['x', 'y'],
      fixedIndices: [{ axisId: 'z', index: 68 }],
      x: 136,
      y: 229,
      width: 4,
      height: 2,
    },
    sampleType: 'uint8',
    expected: [8, 9, 9, 9, 8, 9, 9, 9],
  },
  {
    folder: 'vti',
    files: [
      {
        name: 'channels.vti',
        url: 'https://raw.githubusercontent.com/pyvista/pyvista/025023c40f7be4cec4dc47882ee467525d127a66/pyvista/examples/channels.vti',
        sha256: '21b7873cc9b555286565c59a84c65c1bbf8b3b7e6332027e82d81bf51268f41d',
      },
    ],
    reader: vtiReader,
    dataset: 'cell/facies',
    oracle:
      'VTK 9.3.1 vtkXMLImageDataReader. Reshape the cell scalars to (100, 250, 250) in C order and hash [50, 121:123, 208:212] as big-endian int64. Both rows contain 2,1,1,1.',
    selection: {
      displayAxes: ['x', 'y'],
      fixedIndices: [{ axisId: 'z', index: 50 }],
      x: 208,
      y: 121,
      width: 4,
      height: 2,
    },
    sampleType: 'int64',
    expected: 'f00f7942fc42de42772ad42465b9cc7ff95ace5beffeab59b3aed7f2aaa83591',
  },
]
