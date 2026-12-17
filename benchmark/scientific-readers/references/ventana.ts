import { ventanaReader } from '../../../src/scientific/readers/ventana.ts'
import type { Reference } from './reference.ts'

const slide = {
  folder: 'ventana',
  files: [
    {
      name: 'Ventana-1.bif',
      url: 'https://openslide.cs.cmu.edu/download/openslide-testdata/Ventana/Ventana-1.bif',
      sha256: '2eb05cd8f628c36408c3fde09beeeebaaae90181c4f840d5475ec7594bdcbbb6',
    },
  ],
  reader: ventanaReader,
  sampleType: 'uint8',
} as const

// PathAI DP 200. Each group of four columns repeats 24 pixels from its
// neighbour. The selected crops cross a vertical seam and a TIFF tile row.
export const ventana: readonly Reference[] = [
  {
    ...slide,
    dataset: 'pyramid',
    oracle:
      'libtiff IFD 2, RGB. Use raw columns 12274, 12275, 12300, 12301 to split the third overlap at its midpoint.',
    selection: {
      displayAxes: ['x', 'y'],
      fixedIndices: [],
      x: 12226,
      y: 10239,
      width: 4,
      height: 2,
    },
    expected: [
      209, 174, 181, 199, 159, 167, 174, 152, 173, 135, 117, 139, 199, 166, 175, 179, 144, 151, 156,
      133, 149, 128, 104, 117,
    ],
    tolerance: 2,
  },
  {
    ...slide,
    dataset: 'pyramid',
    oracle:
      'libtiff IFD 4, RGB. Use raw columns 1019, 1020, 1027, 1028 at the first 6-pixel overlap.',
    selection: {
      displayAxes: ['x', 'y'],
      fixedIndices: [],
      resolutionLevel: 2,
      x: 1019,
      y: 2559,
      width: 4,
      height: 2,
    },
    expected: [
      136, 139, 182, 67, 67, 117, 41, 48, 94, 61, 64, 109, 140, 147, 193, 96, 93, 140, 60, 56, 107,
      44, 39, 93,
    ],
    tolerance: 2,
  },
  {
    ...slide,
    dataset: 'probability',
    oracle: 'libtiff TIFFReadScanline, IFD 1, 8-bit Probability_Image.',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 323, y: 1484, width: 4, height: 2 },
    expected: [75, 104, 134, 163, 67, 94, 122, 150],
  },
]
