import { dvReader } from '../../../src/scientific/readers/dv.ts'
import { microManagerReader } from '../../../src/scientific/readers/micro-manager.ts'
import { philipsTiffReader } from '../../../src/scientific/readers/philips-tiff.ts'
import { scnReader } from '../../../src/scientific/readers/scn.ts'
import type { Reference } from './reference.ts'

const archive = 'https://openslide.cs.cmu.edu/download/openslide-testdata'

// Each slide crop crosses both a tile column and a tile row. Values are from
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
  {
    folder: 'micro-manager',
    files: [
      {
        name: 'MMStack_Pos0.ome.tif',
        url: 'https://downloads.openmicroscopy.org/images/Micro-Manager/1.4.22/thomas/test/test2_stack/MMStack_Pos0.ome.tif',
        sha256: '87cccf98fe4c17188a8ce59a0f2312ba71597d8c91974035a39ea0ec24e47db8',
      },
    ],
    reader: microManagerReader,
    dataset: 'position-0',
    oracle:
      'Pillow, physical frame 1. Its TIFF tag 51123 identifies FITC channel 0 at time 0. Physical frame 0 is channel 1.',
    selection: {
      displayAxes: ['x', 'y'],
      fixedIndices: [
        { axisId: 'channel', index: 0 },
        { axisId: 'z', index: 0 },
        { axisId: 'time', index: 0 },
      ],
      x: 63,
      y: 64,
      width: 3,
      height: 2,
    },
    sampleType: 'uint16',
    expected: [3024, 3276, 3528, 3056, 3308, 3559],
  },
  {
    folder: 'dv',
    files: [
      {
        name: 'U2OS_AurB_AurA_001_R3D.dv',
        url: 'https://downloads.openmicroscopy.org/images/DV/U2OS/U2OS_AurB_AurA_001_R3D.dv',
        sha256: '085c346d31c1cee6579111f0a4a538d0ea78185fcd9c00b7b63cf87e7c9cad5e',
      },
    ],
    reader: dvReader,
    dataset: 'image-0',
    oracle:
      'NumPy little-endian uint16 from byte 14336 in T,W,Z,Y,X order. The Resolve3D .dv.log confirms image 34 is the second wavelength at Z index 13.',
    selection: {
      displayAxes: ['x', 'y'],
      fixedIndices: [
        { axisId: 'channel', index: 1 },
        { axisId: 'z', index: 13 },
        { axisId: 'time', index: 0 },
      ],
      x: 253,
      y: 258,
      width: 3,
      height: 2,
    },
    sampleType: 'uint16',
    expected: [126, 125, 117, 119, 131, 124],
  },
  {
    folder: 'dv',
    files: [
      {
        name: 'U20S-RCC1.12_R3D_FRAP.dv',
        url: 'https://downloads.openmicroscopy.org/images/DV/will/FRAP/U20S-RCC1.12_R3D_FRAP.dv',
        sha256: '3eb6176f67118718510031c4c9800a978ce2fba269f18ce2cf36c2c0e7a86b5a',
      },
    ],
    reader: dvReader,
    dataset: 'image-0',
    oracle:
      'NumPy little-endian float32 from byte 31744, shape (64,3,200,200). Time index 9 corresponds to 1.760 seconds in the FRAP recovery log.',
    selection: {
      displayAxes: ['x', 'y'],
      fixedIndices: [
        { axisId: 'channel', index: 0 },
        { axisId: 'z', index: 0 },
        { axisId: 'time', index: 9 },
      ],
      x: 97,
      y: 102,
      width: 3,
      height: 2,
    },
    sampleType: 'float32',
    expected: [
      229.0113525390625, 198.32565307617188, 199.3485107421875, 200.37136840820312,
      195.257080078125, 185.02850341796875,
    ],
  },
]
