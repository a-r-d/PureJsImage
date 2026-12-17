import { n5Reader } from '../../../src/scientific/readers/n5.ts'
import { neuroglancerReader } from '../../../src/scientific/readers/neuroglancer.ts'
import { zarrReader } from '../../../src/scientific/readers/zarr.ts'
import type { Reference } from './reference.ts'

const raw =
  'https://raw.githubusercontent.com/saalfeldlab/n5/41a8b3297165d15bcfde7431f27b18dd494d843f/src/test/resources/backward/data-3.1.3.n5/raw'
const gzip =
  'https://raw.githubusercontent.com/google/tensorstore/d40d3996aba8e2d1e8235bc03e3b3a17ae7fa0f9/tensorstore/driver/n5/testdata/gzip'
const cells =
  'https://raw.githubusercontent.com/ilastik/webilastik/b9b767570b3656afb984ada1feb4e92344941f88/public/images/c_cells_2.precomputed'
const offset =
  'https://raw.githubusercontent.com/d-v-b/refkv/a1c69129907625534a76882271ee8cb04f2a78c1/formats/precomputed/fixtures/precomputed_raw_clipped'
const fortran =
  'https://raw.githubusercontent.com/google/neuroglancer/a92c5e7cdd98626341b3cc1b7ecd982b06c91739/testdata/datasource/zarr/zarr_v2/from_zarr-python/data.zarr/3d.chunked.mixed.i2.F'
const sharded =
  'https://raw.githubusercontent.com/d-v-b/refkv/a1c69129907625534a76882271ee8cb04f2a78c1/formats/zarr3/fixtures/zarr3_hierarchy/sharded'

export const stores: readonly Reference[] = [
  {
    folder: 'n5',
    files: [
      {
        name: 'raw/attributes.json',
        url: `${raw}/attributes.json`,
        sha256: 'f2472b97dbac06b54dc5099fa13ae2501b68e3a5ef21342b56506808ec751430',
      },
      {
        name: 'raw/1/1',
        url: `${raw}/1/1`,
        sha256: 'afe5b20230901d6f42119828d423a630aec865ed4edad6484326dbfc1420364d',
      },
    ],
    reader: n5Reader,
    dataset: 'image-0',
    oracle:
      'The Saalfeld Lab N5 3.1.3 corner block starts with a 12-byte big-endian header reporting shape (2,1). Its last two bytes are both 03.',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], x: 5, y: 4, width: 2, height: 1 },
    sampleType: 'uint8',
    expected: [3, 3],
  },
  {
    folder: 'n5',
    files: [
      {
        name: 'gzip/attributes.json',
        url: `${gzip}/attributes.json`,
        sha256: 'd1130e45186c2838cc2c7877b70aff4f366c83a17f4c4436407884ad1517530c',
      },
      {
        name: 'gzip/0/0',
        url: `${gzip}/0/0`,
        sha256: 'b0337e4f4cadb894ea2297b277c05402d0e0702037a1c53108b8b66a9ad196b0',
      },
      {
        name: 'gzip/0/1',
        url: `${gzip}/0/1`,
        sha256: '4660683d9a8f7e6a6ab435b7d5bfcd549f489c11ce640cf434915d2cc8bf779f',
      },
      {
        name: 'gzip/1/0',
        url: `${gzip}/1/0`,
        sha256: '541c1911c1d15589309b721f14400aeac78f5a6d5cd48aaf8e09dfc961dfada0',
      },
      {
        name: 'gzip/1/1',
        url: `${gzip}/1/1`,
        sha256: 'fc4a90e70264020cfc70f4209b7b18e60a4b688b661446fa4f0f671e52ddc61e',
      },
    ],
    reader: n5Reader,
    dataset: 'image-0',
    oracle:
      'TensorStore gzip fixture. Python gzip.decompress on each payload after 12 bytes and NumPy >u2 shaped (3,2) in Fortran order. Drop the last padding column. Each sample equals 4*x+y.',
    selection: { displayAxes: ['x', 'y'], fixedIndices: [], width: 5, height: 4 },
    sampleType: 'uint16',
    expected: [0, 4, 8, 12, 16, 1, 5, 9, 13, 17, 2, 6, 10, 14, 18, 3, 7, 11, 15, 19],
  },
  {
    folder: 'neuroglancer',
    files: [
      {
        name: 'cells/info',
        url: `${cells}/info`,
        sha256: '1579d19d364222c3df800afe4d29f781716e3c029e2892814d319f71c6303d8f',
      },
      {
        name: 'cells/data/512-697_256-450_0-1',
        url: `${cells}/data/512-697_256-450_0-1`,
        sha256: '80c16afde0503f3711c68e2d9d3e15dc025343268a6157710621fb4c38bf2660',
      },
    ],
    reader: neuroglancerReader,
    dataset: 'image-0',
    oracle:
      'ilastik c_cells_2. NumPy uint8 from the clipped edge file, reshaped to (3,194,185) in C order. Select channel 1 and its last two rows and three columns.',
    selection: {
      displayAxes: ['x', 'y'],
      fixedIndices: [
        { axisId: 'z', index: 0 },
        { axisId: 'channel', index: 1 },
      ],
      x: 694,
      y: 448,
      width: 3,
      height: 2,
    },
    sampleType: 'uint8',
    expected: [94, 107, 100, 93, 86, 98],
  },
  {
    folder: 'neuroglancer',
    files: [
      {
        name: 'offset/info',
        url: `${offset}/info`,
        sha256: '076710845a3b4bd777f21f4750365e1518d7f03f83671fc1ac9c54ac93da209e',
      },
      {
        name: 'offset/s1/1-5_-1-3_2-3',
        url: `${offset}/s1/1-5_-1-3_2-3`,
        sha256: '77821b602315a5289ee9cd0a63b1b87440e44d6d9de242ff12c24463c5449714',
      },
      {
        name: 'offset/s1/5-6_-1-3_2-3',
        url: `${offset}/s1/5-6_-1-3_2-3`,
        sha256: '9086f1cefc36adb09751d05fc2d8dc5fadbee87f87e277c30af6f70f3a642f93',
      },
    ],
    reader: neuroglancerReader,
    dataset: 'image-0',
    oracle:
      'refkv raw clipped scale s1 at voxel offset [1,-1,0]. NumPy reads the final two tiles as four rows of width 4 and 1. Combine columns before slicing the lower right corner.',
    selection: {
      displayAxes: ['x', 'y'],
      fixedIndices: [
        { axisId: 'z', index: 2 },
        { axisId: 'channel', index: 0 },
      ],
      resolutionLevel: 1,
      x: 2,
      y: 2,
      width: 3,
      height: 2,
    },
    sampleType: 'uint8',
    expected: [118, 119, 120, 121, 122, 123],
  },
  {
    folder: 'zarr',
    files: [
      {
        name: 'v2/.zarray',
        url: `${fortran}/.zarray`,
        sha256: '97b831e40dc8559439bb96a895e44e1b62cae85211b7b8d899b6f4c45e20c705',
      },
      {
        name: 'v2/0.0.2',
        url: `${fortran}/0.0.2`,
        sha256: 'a556c14749c2f69ab9d1080e6e3826a686aa519164c16f5eddc56b2eb7ab2604',
      },
    ],
    reader: zarrReader,
    dataset: 'array',
    oracle:
      'Google Neuroglancer zarr-python v2 example. Decode chunk 0.0.2 with libblosc and reshape little-endian int16 to (3,3,1) in Fortran order with NumPy.',
    selection: {
      displayAxes: ['dim1', 'dim0'],
      fixedIndices: [{ axisId: 'dim2', index: 2 }],
      width: 3,
      height: 3,
    },
    sampleType: 'int16',
    expected: [2, 5, 8, 11, 14, 17, 20, 23, 26],
  },
  {
    folder: 'zarr',
    files: [
      {
        name: 'hierarchy/sharded/zarr.json',
        url: `${sharded}/zarr.json`,
        sha256: '94d4a7a434d68b735d77bd8c9101a9c66fb2fd7ddfbc402e2a7cf6e447196f19',
      },
      {
        name: 'hierarchy/sharded/c/0/0',
        url: `${sharded}/c/0/0`,
        sha256: 'b7db84cdeb85dc4be0dcfa5be0fccd92c26345a0d31ad76e754367376f5aec73',
      },
      {
        name: 'hierarchy/sharded/c/1/0',
        url: `${sharded}/c/1/0`,
        sha256: 'ff6ec9a151809ca683a07b59ae06798e565d57cfe9c71d260a7ce9071fe62fae',
      },
    ],
    reader: zarrReader,
    dataset: 'array',
    oracle:
      'refkv indexed v3 shards. NumPy reads the four little-endian uint64 offset and length pairs from the final index of each shard. Decode each 2×2 uint16 tile using libzstd and select rows 3 to 5, columns 1 and 2.',
    selection: {
      displayAxes: ['dim1', 'dim0'],
      fixedIndices: [],
      x: 1,
      y: 3,
      width: 2,
      height: 3,
    },
    sampleType: 'uint16',
    expected: [13, 14, 17, 18, 21, 22],
  },
]
