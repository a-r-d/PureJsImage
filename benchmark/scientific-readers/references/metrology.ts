import { jpkReader } from '../../../src/scientific/readers/jpk.ts'
import { metroproReader } from '../../../src/scientific/readers/metropro.ts'
import { nidReader } from '../../../src/scientific/readers/nid.ts'
import type { Reference } from './reference.ts'

const examples =
  'https://raw.githubusercontent.com/ContactEngineering/SurfaceTopography/e16bb6b587fa7983cb8c62a4c22a3f2d38980fcf/test/file_format_examples/'
const scan = {
  name: 'nid-1.nid',
  url: `${examples}nid-1.nid`,
  sha256: '8cf8349e387979343022e1474a7238366aa326b686490c6cd61c3c426463bf36',
}
const height = {
  name: 'jpk-2.jpk',
  url: `${examples}jpk-2.jpk`,
  sha256: '001e8ec9e3d0e84657d2db4b4627eb8c2cf8177a2399f252cc831465257b6a54',
}
const interferogram = {
  name: 'valid_zygo_dat_file.dat',
  url: 'https://raw.githubusercontent.com/brandondube/prysm/5008f47803af6ff69eed474fca049456076e4a7d/sample_files/valid_zygo_dat_file.dat',
  sha256: '98acd633049e4b8f34345a028f9d5d733a91a9a42355e47850991bb7e1291df3',
}
export const metrology: readonly Reference[] = [
  {
    folder: 'nid',
    files: [scan],
    reader: nidReader,
    dataset: 'channel/1/forward',
    oracle:
      'NumPy 2.3.5 reads eight 256 × 256 little-endian signed int32 images starting at byte 30748. The second image is forward Z. A difference of Gaussians with widths 1.5 and 7 locates an off-center peak at (54,106).',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 52, y: 105, width: 3, height: 2 },
    sampleType: 'int32',
    expected: [-518410756, -518939024, -520594384, -517076296, -518084092, -519356696],
  },
  {
    folder: 'nid',
    files: [scan],
    reader: nidReader,
    dataset: 'channel/1/backward',
    oracle:
      'NumPy 2.3.5 reads the sixth 256 × 256 image at byte 1341468. The same feature peaks at (53,106) in the backward pass with no reversal of either axis.',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 52, y: 105, width: 3, height: 2 },
    sampleType: 'int32',
    expected: [-504482556, -505811988, -507156864, -503703036, -504591776, -506221632],
  },
  {
    folder: 'jpk',
    files: [height],
    reader: jpkReader,
    dataset: 'raw/1',
    oracle:
      'Pillow 13.0.0 decodes TIFF page 1 as signed integers. NumPy 2.3.5 independently reads 512 × 512 big-endian int32 samples at byte 18416.',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 505, y: 506, width: 3, height: 2 },
    sampleType: 'int32',
    expected: [-134720515, -136399435, -137288998, -137150938, -138665335, -139813388],
  },
  {
    folder: 'jpk',
    files: [height],
    reader: jpkReader,
    dataset: 'channel/1',
    oracle:
      'Apply the selected calibrated JPK slot to the Pillow counts with scale -2.627635840938342e-15 and offset 5.642804998686182e-6 m. The whole image RMS agrees with the SurfaceTopography reference of 6.877323e-7 m.',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 505, y: 506, width: 3, height: 2 },
    sampleType: 'float64',
    expected: [
      5.9968014524098535e-6, 6.001213042775922e-6, 6.003550490397495e-6, 6.0031877189932945e-6,
      6.007167002827905e-6, 6.010183668038001e-6,
    ],
  },
  {
    folder: 'metropro',
    files: [interferogram],
    reader: metroproReader,
    dataset: 'intensity',
    oracle:
      'NumPy 2.3.5 reads the unscaled 640 × 480 intensity layer as big-endian uint16 at byte 834.',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 233, y: 171, width: 3, height: 2 },
    sampleType: 'uint16',
    expected: [12, 11, 11, 13, 13, 12],
  },
  {
    folder: 'metropro',
    files: [interferogram],
    reader: metroproReader,
    dataset: 'height',
    oracle:
      'NumPy 2.3.5 reads the 425 × 432 phase at byte 615234 as big-endian int32. Replace codes from 2147483640 up with NaN and multiply valid counts by 9.655761433469134e-12 m. The result matches prysm RMS 44.591 nm and 25.73% dropout.',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 233, y: 171, width: 3, height: 2 },
    sampleType: 'float64',
    expected: [
      -3.6431187888479044e-8, -3.514697161782765e-8, -3.6189793852642316e-8, -3.715536999598923e-8,
      -3.668223768574924e-8, -3.756091197619493e-8,
    ],
  },
  {
    folder: 'metropro',
    files: [interferogram],
    reader: metroproReader,
    dataset: 'height',
    oracle:
      'NumPy 2.3.5 CSV export of the complete phase-derived height field. The first row contains reserved codes on either side of a valid sample at column 194.',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 193, y: 0, width: 3, height: 1 },
    sampleType: 'float64',
    expected: [Number.NaN, -3.96369006843908e-8, Number.NaN],
  },
]
