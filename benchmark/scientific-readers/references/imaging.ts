import { afniReader, createAfniReader } from '../../../src/scientific/readers/afni.ts'
import { dicomReader } from '../../../src/scientific/readers/dicom.ts'
import { flirReader } from '../../../src/scientific/readers/flir.ts'
import { mghReader } from '../../../src/scientific/readers/mgh.ts'
import { createParRecReader } from '../../../src/scientific/readers/par-rec.ts'
import { pds4Reader } from '../../../src/scientific/readers/pds4.ts'
import { segyReader } from '../../../src/scientific/readers/segy.ts'
import type { Reference } from './reference.ts'

const navcam =
  'https://pds-imaging.jpl.nasa.gov/data/mars2020/mars2020_navcam_ops_calibrated/data/sol/00002/ids/rdr/ncam/'
const product = 'NAFC0002_0667129561_000RASLN0010052AUT_04096_0A02I3J02'
const thermimage =
  'https://raw.githubusercontent.com/gtatters/Thermimage/cb244dac8fffaac50b1ba8bbbf58b7d37b5d96e1/Uploads/'
const nibabel =
  'https://raw.githubusercontent.com/nipy/nibabel/853a7ff435ff3ae353037cd971b43749242e2b1b/nibabel/tests/data/'

const segyio =
  'https://raw.githubusercontent.com/equinor/segyio/4b914fffeb11905953ab5ad9c989152dd2e1ee6f/test-data/'

export const imaging: readonly Reference[] = [
  {
    folder: 'pds4',
    files: [
      {
        name: `${product}.xml`,
        url: `${navcam}${product}.xml`,
        sha256: '3f071c0cb842e8b5c836d9692e6ebeda818ecb5bb95447dc71619f193f310742',
      },
      {
        name: `${product}.IMG`,
        url: `${navcam}${product}.IMG`,
        sha256: '62e1d1e92b96497c7acbd7f6cea462907d1a5f6d1b7fd5e769082badb4ad2c9f',
      },
    ],
    reader: pds4Reader,
    dataset: 'nafc0002_0667129561_000rasln0010052aut_04096_0a02i3j',
    oracle:
      'GDAL 3.10.3 PDS4 driver on Perseverance Navcam Sol 2. gdal_translate -of XYZ -b 2 -srcwin 3 401 3 2 NAFC*.xml /vsistdout/ includes two missing pixels with stored code zero.',
    selection: {
      displayAxes: ['x', 'y'],
      fixedIndices: [{ axisId: 'band', index: 1 }],
      x: 3,
      y: 401,
      width: 3,
      height: 2,
    },
    sampleType: 'int16',
    expected: [0, 2172, 2062, 0, 2137, 2014],
  },
  {
    folder: 'flir',
    files: [
      {
        name: 'SampleFLIR.jpg',
        url: `${thermimage}SampleFLIR.jpg`,
        sha256: '2bd7ac42d752fcf6053d8fa54ef9315dfa8eab2f5b2c72a449f9c1a9af1c3a73',
      },
    ],
    reader: flirReader,
    dataset: 'thermal',
    oracle: `Pillow crop (213,189,216,191) from the independent 16-bit detector export ${thermimage}SampleFLIR.png, SHA-256 f97edff43247c8cb9461f32cb5db2aaef7a8d020b83e4c601cb9c5e56494eebb.`,
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 213, y: 189, width: 3, height: 2 },
    sampleType: 'uint16',
    expected: [19055, 19054, 19059, 19060, 19055, 19052],
  },
  {
    folder: 'mgh',
    files: [
      {
        name: 'brain.mgz',
        url: 'https://raw.githubusercontent.com/mne-tools/mne-testing-data/5be5d24b7f0fdacd7a89866fdfdaf46a245f4081/subjects/sample/mri/brain.mgz',
        sha256: '858b49916ff47690f7a2e988a2234f3fc87fe5933ec3a0df2c472133d189025b',
      },
    ],
    reader: mghReader,
    dataset: 'volume',
    oracle:
      'NiBabel 5.3.2 dataobj.get_unscaled()[107:109,133:135,116].T on MNE brain.mgz. Storage axes point along RAS X, Z and Y.',
    selection: {
      displayAxes: ['x', 'z'],
      fixedIndices: [{ axisId: 'y', index: 116 }],
      x: 107,
      y: 133,
      width: 2,
      height: 2,
    },
    sampleType: 'uint8',
    expected: [38, 66, 39, 73],
  },
  {
    folder: 'afni',
    files: [
      {
        name: 'example4d+orig.HEAD',
        url: `${nibabel}example4d+orig.HEAD`,
        sha256: '9c12a532a980bef5479bcdc63b0f398d250a80012c3ae33ac14abcb9a0d8a576',
      },
      {
        name: 'example4d+orig.BRIK.gz',
        url: `${nibabel}example4d+orig.BRIK.gz`,
        sha256: '76ee906d4e79f2420abc2627070e599bf34fc31f16038a8ab0baae82b31c63c9',
      },
    ],
    reader: afniReader,
    dataset: 'brick-2',
    oracle:
      'NiBabel 5.3.2 dataobj.get_unscaled()[14:17,12:14,9,2].T on example4d+orig. Keep the companion compressed.',
    selection: {
      displayAxes: ['x', 'y'],
      fixedIndices: [{ axisId: 'z', index: 9 }],
      x: 14,
      y: 12,
      width: 3,
      height: 2,
    },
    sampleType: 'int16',
    expected: [2043, 1758, 1565, 2499, 2298, 2087],
  },
  {
    folder: 'afni',
    files: [
      {
        name: 'scaled+tlrc.HEAD',
        url: `${nibabel}scaled+tlrc.HEAD`,
        sha256: '878b7f260271c146db584c5706fa200f6befebfc0ec945613f7bc60e2cf9a5d6',
      },
      {
        name: 'scaled+tlrc.BRIK',
        url: `${nibabel}scaled+tlrc.BRIK`,
        sha256: '50d211c725fcf4bd6a41757ccaf6975dd3a8e32bdd56e09613269a9cdeeb233b',
      },
    ],
    reader: createAfniReader({ values: 'scaled' }),
    dataset: 'brick-0',
    oracle:
      'NiBabel 5.3.2 get_fdata()[12:15,16:18,32,0].T on scaled+tlrc with a factor of 3.883363e-08.',
    selection: {
      displayAxes: ['x', 'y'],
      fixedIndices: [{ axisId: 'z', index: 32 }],
      x: 12,
      y: 16,
      width: 3,
      height: 2,
    },
    sampleType: 'float64',
    expected: [
      0.00052254532528, 0.00051870079591, 0.00048095450755, 0.00047128493367999994,
      0.00046425604664999997, 0.00044091703501999995,
    ],
    tolerance: 1e-16,
  },

  {
    folder: 'par-rec',
    files: [
      {
        name: 'phantom_varscale.PAR',
        url: `${nibabel}phantom_varscale.PAR`,
        sha256: 'feedb5ed454ceb83b79454004e7059fec43c3be1f16b85a8e7cb8f4cc89a2384',
      },
      {
        name: 'phantom_varscale.REC',
        url: `${nibabel}phantom_varscale.REC`,
        sha256: '6a27cb6d719ed93f5ce2df947c6f8dbfaba5d458cfc7fc985099dbe5424b2aac',
      },
    ],
    reader: createParRecReader({ values: 'fp' }),
    dataset: 'volume',
    oracle:
      'NiBabel 5.3.2 parrec.load("phantom_varscale.PAR", scaling="fp").get_fdata()[23:26,17:19,4,2].T on an oblique EPI acquisition with different intercepts and slopes per slice.',
    selection: {
      displayAxes: ['voxel-x', 'voxel-y'],
      fixedIndices: [
        { axisId: 'voxel-z', index: 4 },
        { axisId: 'dynamic', index: 2 },
      ],
      x: 23,
      y: 17,
      width: 3,
      height: 2,
    },
    sampleType: 'float64',
    expected: [
      67.89551515351707, 814.8795670440093, 67.89551515351707, -181.09916880998034,
      -181.09916880998034, 316.8901991170145,
    ],
    tolerance: 1e-9,
  },

  {
    folder: 'segy',
    files: [
      {
        name: 'f3.sgy',
        url: `${segyio}f3.sgy`,
        sha256: '6008d05547c6b8f6050cea7ca4683f1be3fac260235cad47eb5e61ee05d2ce23',
      },
    ],
    reader: segyReader,
    dataset: 'seismic',
    oracle:
      'segyio 1.9.14 trace.raw[206:208][:,23:26] on the cropped North Sea F3 survey. Inline 122, crosslines 883 and 884. The fixed binary header declares 75 samples at 4 ms intervals.',
    selection: {
      displayAxes: ['sample', 'crossline'],
      fixedIndices: [{ axisId: 'inline', index: 11 }],
      x: 23,
      y: 8,
      width: 3,
      height: 2,
    },
    sampleType: 'int16',
    expected: [1711, 1449, 1858, 2374, 1167, -181],
  },
  {
    folder: 'segy',
    files: [
      {
        name: 'small.sgy',
        url: `${segyio}small.sgy`,
        sha256: 'e939ed45a8258f1fbaf3c21ca83f54369c4c4def79384b4cb0fc069a4eb1a191',
      },
    ],
    reader: segyReader,
    dataset: 'seismic',
    oracle:
      'segyio 1.9.14 trace.raw[7:9][:,23:26] on the IBM hexadecimal float sample. Inline 2, crosslines 22 and 23.',
    selection: {
      displayAxes: ['sample', 'crossline'],
      fixedIndices: [{ axisId: 'inline', index: 1 }],
      x: 23,
      y: 2,
      width: 3,
      height: 2,
    },
    sampleType: 'float64',
    expected: [
      2.2202301025390625, 2.2202396392822266, 2.2202491760253906, 2.230229377746582,
      2.2302398681640625, 2.2302494049072266,
    ],
  },

  {
    folder: 'dicom-wsi',
    files: [
      {
        name: 'sm_image.dcm',
        url: 'https://raw.githubusercontent.com/ImagingDataCommons/highdicom/94931a3fff02b83fc5f83c4a3a7b06bbef6d1425/data/test_files/sm_image.dcm',
        sha256: 'a2d672f55c00ff24f9c836b3b01f9d2d3b254731b800ef9a9ea33f373d315af5',
      },
    ],
    reader: dicomReader,
    dataset: 'slide',
    oracle:
      'pydicom 3.0.1 pixel_array.reshape(5,5,10,10,3).transpose(0,2,1,3,4).reshape(50,50,3) gives the full native RGB matrix from 25 frames.',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 0, y: 0, width: 50, height: 50 },
    sampleType: 'uint8',
    expected: 'c05080458a5d583e86f8a28b3aea56344470450c12b89b7a00476e936fc272cb',
  },
  {
    folder: 'dicom-wsi',
    files: [
      {
        name: 'ham-6.dcm',
        url: 'https://openslide.cs.cmu.edu/download/openslide-testdata/DICOM/Hamamatsu-2.zip',
        sha256: 'c8ea3ccb3f089584065a8f8d249bb4ded38ecabaca3fb10c85bdf7ff9dbd6fa6',
      },
    ],
    reader: dicomReader,
    dataset: 'slide',
    oracle:
      'Extract “A1 - 2026-05-29 10.08.06.6.dcm” as ham-6.dcm from CC0 Hamamatsu-2.zip (SHA-256 4e5eb397622044167b83b33bd047ded1ea7e35f08146893948d4b1a79dced470). pydicom 3.0.1 generate_frames and Pillow 13.0.0 RGB across four JPEG tiles. Allow two levels per channel for JPEG rounding.',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 511, y: 511, width: 3, height: 2 },
    sampleType: 'uint8',
    expected: [
      225, 201, 217, 216, 135, 194, 209, 128, 187, 217, 200, 208, 210, 136, 185, 213, 129, 188,
    ],
    tolerance: 2,
  },
]
