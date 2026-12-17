import { miraxReader } from '../../../src/scientific/readers/mirax.ts'
import type { Reference } from './reference.ts'

const small = 'https://openslide.cs.cmu.edu/download/openslide-testdata/Mirax/CMU-1-Saved-1_16.zip'
const half = 'https://openslide.cs.cmu.edu/download/openslide-testdata/Mirax/CMU-1-Saved-1_2.zip'
const files = [
  {
    name: 'CMU-1-Saved-1_16.mrxs',
    url: small,
    sha256: 'f5c96ff978fef7273f2f1971f265457aa1a4f277008a81d64a9769bc7a0b1f26',
  },
  {
    name: 'CMU-1-Saved-1_16/Slidedat.ini',
    url: small,
    sha256: '9f9e494ae69d3ba43d71cef8bdf85f723c0517d7321115fdefa7a7ebef7a5daa',
  },
  {
    name: 'CMU-1-Saved-1_16/Index.dat',
    url: small,
    sha256: '8e8c9857a70379e0355754abc040b6e9532797b768ffc8c085753e790d17fc17',
  },
  {
    name: 'CMU-1-Saved-1_16/Data0000.dat',
    url: small,
    sha256: '509f1acc1d69bdcbf5e7bd7f70661a31f8b261b39b25b66a8ec04cb4b9ce9d2f',
  },
  {
    name: 'CMU-1-Saved-1_16/Data0017.dat',
    url: small,
    sha256: '3cc8ecabdde60615d50f2cbbb84355fde650c3c610d3dc20ba9a600a748fb934',
  },
]

export const mirax: readonly Reference[] = [
  {
    folder: 'mirax',
    files,
    reader: miraxReader,
    dataset: 'image',
    oracle:
      'Unzip with directory names intact. OpenSlide 4.0.1 read_region((618, 6523), 0, (5, 3)).tobytes() includes two transparent columns and three columns from the first active field.',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 618, y: 6523, width: 5, height: 3 },
    sampleType: 'uint8',
    expected: 'cee86681cdfe003ed15c24591597fc58d7a56c316b640f689c6b65dd5cc84e23',
  },
  {
    folder: 'mirax',
    files,
    reader: miraxReader,
    dataset: 'image',
    oracle:
      'Unzip with directory names intact. OpenSlide 4.0.1 read_region((4651, 9842), 0, (5, 3)) crosses cameras 15371 and 15372 from two JPEGs containing 16 fields each. Allow two units of JPEG rounding.',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 4651, y: 9842, width: 5, height: 3 },
    sampleType: 'uint8',
    expected: [
      117, 66, 125, 255, 223, 170, 226, 255, 234, 198, 236, 255, 247, 209, 250, 255, 213, 174, 219,
      255, 89, 43, 105, 255, 108, 65, 118, 255, 101, 64, 108, 255, 195, 156, 203, 255, 237, 198,
      245, 255, 123, 74, 139, 255, 110, 65, 122, 255, 91, 54, 108, 255, 87, 48, 103, 255, 151, 112,
      165, 255,
    ],
    tolerance: 2,
  },
  {
    folder: 'mirax',
    files: [
      {
        name: 'CMU-1-Saved-1_2.mrxs',
        url: half,
        sha256: 'f5c96ff978fef7273f2f1971f265457aa1a4f277008a81d64a9769bc7a0b1f26',
      },
      {
        name: 'CMU-1-Saved-1_2/Slidedat.ini',
        url: half,
        sha256: '575c721ca332d3826e8dc634e1c393b93c902324fbbc0ee8d52921ef6731ac33',
      },
      {
        name: 'CMU-1-Saved-1_2/Index.dat',
        url: half,
        sha256: '6bf58b06c860b8959d4b7f4963d051dc19127ae716730cc906b28808a356438d',
      },
      {
        name: 'CMU-1-Saved-1_2/Data0000.dat',
        url: half,
        sha256: '95c9dcfc47ec4846eabe55c0f78011c03a4c1337fc9eb758eecd6bf9eac4faba',
      },
      {
        name: 'CMU-1-Saved-1_2/Data0020.dat',
        url: half,
        sha256: 'b616f2bc4a000e9623c957f79eaf1e94d45b966e1c5abf527271018a1e85c86c',
      },
    ],
    reader: miraxReader,
    dataset: 'image',
    oracle:
      'Unzip with directory names intact. OpenSlide 4.0.1 read_region((10571, 49041), 0, (5, 3)) at a three-JPEG seam. Camera 9521 supplies the first row and the lower tile of camera 9520 supplies the next two. Allow two units of JPEG rounding.',
    selection: {
      displayAxes: ['x', 'y'],
      fixedIndices: [],
      x: 10571,
      y: 49041,
      width: 5,
      height: 3,
    },
    sampleType: 'uint8',
    expected: [
      255, 219, 247, 255, 214, 156, 206, 255, 175, 95, 164, 255, 183, 85, 172, 255, 192, 81, 176,
      255, 255, 230, 255, 255, 255, 212, 251, 255, 241, 181, 235, 255, 203, 133, 196, 255, 163, 82,
      158, 255, 255, 232, 255, 255, 255, 212, 251, 255, 240, 183, 234, 255, 204, 135, 198, 255, 163,
      87, 162, 255,
    ],
    tolerance: 2,
  },
]
