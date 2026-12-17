import { edfReader } from '../../../src/scientific/readers/edf.ts'
import { nanonis3dsReader } from '../../../src/scientific/readers/nanonis-3ds.ts'
import { sifReader } from '../../../src/scientific/readers/sif.ts'
import { smvReader } from '../../../src/scientific/readers/smv.ts'
import { speReader } from '../../../src/scientific/readers/spe.ts'
import type { Reference } from './reference.ts'

export const detectors: readonly Reference[] = [
  {
    folder: 'nanonis-3ds',
    files: [
      {
        name: 'Bias_spectroscopy.3ds',
        url: 'https://raw.githubusercontent.com/alexriss/SpmGrids.jl/79442226bc1aaea06da92db1f5395e5b1164414e/docs/src/Bias_spectroscopy.3ds',
        sha256: '4946835d559495d05d4f625bf360ca113f4fc5f1ff3830a6553a9dc88d551949',
      },
    ],
    reader: nanonis3dsReader,
    dataset: 'channel/0',
    oracle:
      'NumPy 2.3.5 big-endian float32 records at byte 5051. Each point of the 20 × 20 grid has 18 parameters and ten curves of 128 samples. Average channel 0 in float64 over indices 83 through 86 selected by the falling voltage in channel 2.',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 17, y: 18, width: 3, height: 2 },
    reduction: { spectralAxis: 'bias', from: -0.005, to: 0.005, reduction: 'mean' },
    sampleType: 'float64',
    expected: [
      1.796077189427682e-12, 2.376840654090724e-12, 1.8714841010453523e-12, 1.905371219417147e-12,
      2.3389993690807118e-12, 2.363979671737848e-12,
    ],
  },
  {
    folder: 'edf',
    files: [
      {
        name: 'MultiFrame.edf',
        url: 'https://www.silx.org/pub/fabio/testimages/MultiFrame.edf',
        sha256: '0d5acff8565b30b08d219b821b711c9f40f3441a2da65b6bfe85d37fca862a48',
      },
    ],
    reader: edfReader,
    dataset: 'frame/1',
    oracle:
      'FabIO also distributes the last frame as MultiFrame-Frame1.edf. NumPy 2.3.5 reads the separate file as little-endian float32 at byte 1024 with 1043 rows of 981 pixels.',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 113, y: 682, width: 3, height: 2 },
    sampleType: 'float32',
    expected: [46376071168, 58580299776, 43935223808, 61021147136, 58580299776, 70784532480],
  },
  {
    folder: 'smv',
    files: [
      {
        name: 'mb_LP_1_001.img',
        url: 'https://www.silx.org/pub/fabio/testimages/mb_LP_1_001.img',
        sha256: 'd14cae27c7b1a815a437a50b772feee6027691b4adeed1f690b370c7bc86b7fe',
      },
    ],
    reader: smvReader,
    dataset: 'image',
    oracle:
      'Compare the big-endian SMV exposure to the independent EDF file mb_LP_1_001.edf in the FabIO archive. NumPy 2.3.5 reads the EDF as 3072 × 3072 little-endian float32 at byte 1024.',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 1785, y: 1201, width: 3, height: 2 },
    sampleType: 'uint16',
    expected: [212, 211, 225, 223, 224, 222],
  },
  {
    folder: 'spe',
    files: [
      {
        name: 'ten_frames_two_rois_different_binning.spe',
        url: 'https://raw.githubusercontent.com/ashirsch/spe2py/cf5534bb997774e5edf2fa4f7385214ea835cd8b/tests/test_files/ten_frames_two_rois_different_binning.spe',
        sha256: '75c0562350706f3169544daf296afa8045c6d90d069f192f0dbde660edae595b',
      },
    ],
    reader: speReader,
    dataset: 'roi/1',
    oracle:
      'ElementTree and NumPy 2.3.5. The second region uses 2 × 5 binning. Read the last 256 × 46 image as little-endian uint16 at byte 225704 plus nine frame strides of 245156 bytes.',
    selection: {
      displayAxes: ['x', 'y'],
      fixedIndices: [{ axisId: 'frame', index: 9 }],
      x: 253,
      y: 44,
      width: 3,
      height: 2,
    },
    sampleType: 'uint16',
    expected: [8208, 7945, 7124, 7978, 8186, 7268],
  },
  {
    folder: 'spe',
    files: [
      {
        name: 'lightfield_demo.spe',
        url: 'https://raw.githubusercontent.com/AntoineTUE/spexread/b435f59bd23d89609eed1fb45b18f27d2de2507e/tests/test_files/lightfield_demo.spe',
        sha256: '7f9a709d1ea7664bd7b138c457deaa04d53b106e2211a1eae1d0870e73dedcc6',
      },
    ],
    reader: speReader,
    dataset: 'roi/1',
    oracle:
      'ElementTree selects indices 511 through 514 using the XML wavelength table. NumPy 2.3.5 sums those columns from little-endian uint16 rows of 1024 at byte 161796 with a frame stride of 315424 bytes.',
    selection: { displayAxes: ['y', 'frame'], fixedIndices: [], x: 75, y: 8, width: 2, height: 2 },
    reduction: { spectralAxis: 'x', from: 500, to: 500.5, reduction: 'sum' },
    sampleType: 'float64',
    expected: [37476, 37348, 35524, 35412],
  },
  {
    folder: 'sif',
    files: [
      {
        name: 'nd_lum_image_no_glue.sif',
        url: 'https://raw.githubusercontent.com/fujiisoup/sif_parser/8362a4844d7521c8cbd889ff80694332281ed1d8/testings/examples_with_calibration/nd_lum_image_no_glue.sif',
        sha256: 'adf94206d113bd457649f177b0b73cec8644c90f82401e436678e28cefaf7334',
      },
    ],
    reader: sifReader,
    dataset: 'image',
    oracle:
      'NumPy 2.3.5 reads the first 10240 rows of the matching nd_lum_image_no_glue.asc export. Drop the pixel index, reshape the values to [10, 1024, 101] and transpose each image before cropping.',
    selection: {
      displayAxes: ['x', 'y'],
      fixedIndices: [{ axisId: 'frame', index: 9 }],
      x: 1021,
      y: 99,
      width: 3,
      height: 2,
    },
    sampleType: 'float32',
    expected: [184, 62, -46, -25, 25, 24],
  },
  {
    folder: 'sif',
    files: [
      {
        name: 'measurement.sif',
        url: 'https://raw.githubusercontent.com/fujiisoup/sif_parser/8362a4844d7521c8cbd889ff80694332281ed1d8/testings/issue33/measurement.sif',
        sha256: '306c02d2f31b6017fa95b8ce451ce2c7c2726635484b5cda364f513369938e93',
      },
    ],
    reader: sifReader,
    dataset: 'image',
    oracle:
      'NumPy 2.3.5 evaluates the stored wavelength polynomial on detector positions 1 through 1024. Sum zero-based indices 406 through 409 in the last three of 20 little-endian float32 spectra at byte 3146.',
    selection: { displayAxes: ['y', 'frame'], fixedIndices: [], x: 0, y: 17, width: 1, height: 3 },
    reduction: { spectralAxis: 'x', from: 555, to: 555.2, reduction: 'sum' },
    sampleType: 'float64',
    expected: [3502, 3645, 3573],
  },
]
