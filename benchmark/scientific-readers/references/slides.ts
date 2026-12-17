import { philipsTiffReader } from '../../../src/scientific/readers/philips-tiff.ts'
import { scnReader } from '../../../src/scientific/readers/scn.ts'
import type { Reference } from './reference.ts'

const archive = 'https://openslide.cs.cmu.edu/download/openslide-testdata'

// Each crop crosses both a tile column and a tile row. Values are from
// libtiff's TIFFReadTile after selecting the physical directory by number.
export const slides: readonly Reference[] = [
  {
    folder: 'scn',
    files: [
      {
        name: 'Leica-1.scn',
        url: `${archive}/Leica/Leica-1.scn`,
        sha256: '63a3c00fef5215497a9725cf19092a93f7f5ff855ce8561af74b087631831a97',
      },
    ],
    reader: scnReader,
    dataset: 'region-0',
    oracle: 'libtiff, IFD 3, JPEGCOLORMODE_RGB',
    selection: {
      displayAxes: ['x', 'y'],
      fixedIndices: [],
      x: 17919,
      y: 18943,
      width: 3,
      height: 2,
    },
    sampleType: 'uint8',
    expected: [
      136, 93, 172, 174, 103, 161, 191, 120, 176, 175, 115, 167, 183, 106, 158, 188, 114, 165,
    ],
    tolerance: 2,
  },
  {
    folder: 'scn',
    files: [
      {
        name: 'Leica-Fluorescence-1.scn',
        url: `${archive}/Leica/Leica-Fluorescence-1.scn`,
        sha256: 'a9037f7d683dc0a95e2e5f33bceee71f0449042e70e6d1421ca580bcd97a023a',
      },
    ],
    reader: scnReader,
    dataset: 'region-0',
    oracle: 'libtiff, IFD 8, grayscale fluorescence channel 2',
    selection: {
      displayAxes: ['x', 'y'],
      fixedIndices: [{ axisId: 'channel', index: 2 }],
      x: 2047,
      y: 3071,
      width: 3,
      height: 2,
    },
    sampleType: 'uint8',
    expected: [15, 20, 28, 9, 16, 26],
    tolerance: 1,
  },
  {
    folder: 'philips-tiff',
    files: [
      {
        name: 'Philips-1.tiff',
        url: `${archive}/Philips-TIFF/Philips-1.tiff`,
        sha256: 'f606e8ef726a42840a2e0d33d3ffcd1afe9ea52ff98ef0880502958c2a07fe3c',
      },
    ],
    reader: philipsTiffReader,
    dataset: 'pyramid',
    oracle: 'libtiff, IFD 2, JPEGCOLORMODE_RGB with alpha 255 for stored pixels',
    selection: {
      displayAxes: ['x', 'y'],
      fixedIndices: [],
      resolutionLevel: 2,
      x: 5119,
      y: 4095,
      width: 3,
      height: 2,
    },
    sampleType: 'uint8',
    expected: [
      92, 39, 147, 255, 161, 107, 195, 255, 198, 139, 223, 255, 59, 10, 125, 255, 199, 144, 209,
      255, 234, 181, 253, 255,
    ],
    tolerance: 2,
  },
  {
    folder: 'philips-tiff',
    files: [
      {
        name: 'Philips-4.tiff',
        url: `${archive}/Philips-TIFF/Philips-4.tiff`,
        sha256: '6a743d3bbf721a63f1fc2920f41ddcca43571346665114c6827e63efe034a0b0',
      },
    ],
    reader: philipsTiffReader,
    dataset: 'pyramid',
    oracle:
      'libtiff, IFD 0, zero offset and byte count mark empty tiles. Other pixels use JPEGCOLORMODE_RGB and alpha 255.',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 15871, y: 511, width: 3, height: 2 },
    sampleType: 'uint8',
    expected: [
      0, 0, 0, 0, 254, 254, 254, 255, 254, 254, 254, 255, 0, 0, 0, 0, 254, 254, 254, 255, 254, 254,
      254, 255,
    ],
    tolerance: 2,
  },
]
