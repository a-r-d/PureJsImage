import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { geoReaders } from '../src/geo/readers/all.ts'
import { MemorySource } from '../src/source.ts'

// PureJsImage-corpus 99a2387a, Rasterio 1.5.2 and GDAL 3.12.2.
// Each expected digest covers the native little-endian plane followed by the
// GDAL validity bytes. See docs/geo-terrain-grids.md for the measurement recipe.
const references = [
  {
    name: 'gsg_7binary.grd',
    reader: 'surfer',
    input: '2d2a1dc6f98b1782d603ef6a1c8f0a308e614cbc5b4c03174ea6823c8309360e',
    expected: '365181b53a188e5dd08f4b98f5d329db9e129bd95c92d55e6db1979cb91ed3c3',
    width: 20,
    height: 20,
    type: 'float64',
    noData: 1.70141e38,
    scale: 1,
    offset: 0,
    corner: [60, 0, 440720, 0, -60, 3751320],
    point: false,
  },
  {
    name: 'gsg_ascii.grd',
    reader: 'surfer',
    input: 'f92901f0bb90cfab19e30f32de6ec6cf6320d41a6274af954beb08c2bc5e2ad4',
    expected: '365181b53a188e5dd08f4b98f5d329db9e129bd95c92d55e6db1979cb91ed3c3',
    width: 20,
    height: 20,
    type: 'float64',
    noData: 1.70141e38,
    scale: 1,
    offset: 0,
    corner: [60, 0, 440720, 0, -60, 3751320],
    point: false,
  },
  {
    name: 'gsg_binary.grd',
    reader: 'surfer',
    input: '9bf48b35738c7f63fa09a059e91d6227ced10edd5ec59286d40aafb4097973b4',
    expected: '95f1970497f8f4b2c8d18485d6913b2743b6c37533d9f894c6077a45f9ad90ef',
    width: 20,
    height: 20,
    type: 'float32',
    noData: 1.701410009187828e38,
    scale: 1,
    offset: 0,
    corner: [60, 0, 440720, 0, -60, 3751320],
    point: false,
  },
  {
    name: 'grassascii.txt',
    reader: 'grass-ascii',
    input: 'b14e7a6202e49d2024091e775a63a46735e4d55ea2a7bab965b9d46b36f499bf',
    expected: 'cd4a3652b5332e5de85aac4e409d866ce10e3421f294047215db33daf614f1c3',
    width: 4,
    height: 6,
    type: 'int32',
    noData: null,
    scale: 1,
    offset: 0,
    corner: [62.5, 0, -100, 0, -41.666666666666664, 250],
    point: false,
  },
  {
    name: 'small.gxf',
    reader: 'gxf',
    input: 'aef9868b28a1015d02717098e9bd068229b28c0af774036ba1b929932691fda0',
    expected: '698b945d140044067e1993e3fae6e716ac196d0ed1646c341a0fd1c829c1516f',
    width: 4,
    height: 3,
    type: 'float32',
    noData: null,
    scale: 1,
    offset: 0,
    corner: [1, 0, -0.5, 0, -1, 2.5],
    point: false,
  },
  {
    name: 'small2.gxf',
    reader: 'gxf',
    input: '86bc6dacac83e71fe2152e385d05299baf770e2bf4d535cc252f78eb5d281308',
    expected: 'c1ec0bbc8688a26c1efb3ec2bc8608726bae26f0a2a5dc18a9b27606b108c892',
    width: 10,
    height: 8,
    type: 'float32',
    noData: null,
    scale: 1,
    offset: 0,
    corner: [12.5, 0, 1749993.75, 0, -12.5, 4343.75],
    point: false,
  },
  {
    name: 'test.isg',
    reader: 'isg',
    input: '988b2eb233168d1672c50afa5cd875bcd0bc8d48b3f77247c6d6da67976efbc2',
    expected: 'c051e1a8603c8ac705c79008c903dab82d4a95417b8ede0c89f565d783616c06',
    width: 6,
    height: 4,
    type: 'float32',
    noData: -9999,
    scale: 1,
    offset: 0,
    corner: [0.25, 0, 120, 0, -0.25, 41],
    point: false,
  },
  {
    name: 'ter6test.ter',
    reader: 'leveller',
    input: '2fa83cea882bf93240a30f9291f12c7646cf97b6d42c35b5523335ff5e262114',
    expected: '835b3acf1fa3f24af9235bc728e8375c6a83c250e07a2388e3e561ecba8d5c1f',
    width: 64,
    height: 96,
    type: 'float32',
    noData: null,
    scale: 10,
    offset: 0,
    corner: [10, 0, -315, 0, 10, -475],
    point: true,
  },
  {
    name: 'float32.ter',
    reader: 'terragen',
    input: 'fde3b9645e94aa85516e72d7faf686cedf58884e3628642269c2a11b7144015d',
    expected: 'dd5a28e23dcfd7a3673cc5e82d40cd71a40ad25ed1b57c63cbb5687c044c917f',
    width: 20,
    height: 20,
    type: 'int16',
    noData: null,
    scale: 0.0054931640625,
    offset: 120,
    corner: [60, 0, 0, 0, 60, 0],
    point: true,
  },
  {
    name: 'fakejdem.mem',
    reader: 'jdem',
    input: 'a05187aa758d6688bb501c9f8b591788fe79342543d6d26f0e29f8cd8d939b9b',
    expected: '33dbbd07f1fefeba694fb8b313aa553829c623cc424ffd6435fbe5ff51eb236a',
    width: 2,
    height: 2,
    type: 'float32',
    noData: null,
    scale: 1,
    offset: 0,
    corner: [0.5, 0, 1, 0, -0.5, 50],
    point: false,
  },
  {
    name: 'n43_sparse_cols.dt0',
    reader: 'dted',
    input: '9d212baa95495e2fcd93aaaa58ddb9fe044dbd862cbf233127005a355ab4513b',
    expected: 'c81f141b98a1dbd6c6f5acc1d908e95b2baa53bab7739b45701d84b4b511419b',
    width: 121,
    height: 121,
    type: 'int16',
    noData: -32767,
    scale: 1,
    offset: 0,
    corner: [
      0.008333333333333333, 0, -80.00416666666666, 0, -0.008333333333333333, 44.00416666666666,
    ],
    point: true,
  },
  {
    name: 'n43_wgs72.dt0',
    reader: 'dted',
    input: '74e76027797f5f3035ef08fc20357f1762f5d12a11cdb1c570f2865acce75c76',
    expected: '986f36a4a08eba4f38b93d0b8a41d6aae606a62cf714e751d6bdcc6659ad77b0',
    width: 121,
    height: 121,
    type: 'int16',
    noData: -32767,
    scale: 1,
    offset: 0,
    corner: [
      0.008333333333333333, 0, -80.00416666666666, 0, -0.008333333333333333, 44.00416666666666,
    ],
    point: true,
  },
] as const

const root = resolve(process.argv[2] ?? '../PureJsImage-corpus', '.cache/blobs/sha256')
let cells = 0
for (const ref of references) {
  const { input, name, width, height, point, corner } = ref
  const bytes = await readFile(resolve(root, input.slice(0, 2), input))
  assert.equal(createHash('sha256').update(bytes).digest('hex'), input, name)
  const context = { primary: { name, id: input, source: new MemorySource(bytes) } }
  const reader = geoReaders.find((r) => r.descriptor.id === `purejsimage/geo/${ref.reader}`)
  assert(reader && (await reader.probe(context)).confidence > 0, name)
  const doc = await reader.open(context)
  try {
    const ds = await doc.openDataset('grid')
    const { grid, bands, sampleType, primaryLevelId } = ds.descriptor
    assert.deepEqual([grid.width, grid.height, sampleType], [width, height, ref.type], name)
    assert.equal(grid.pixelRegistration, point ? 'pixel-is-point' : 'pixel-is-area', name)
    const marker = grid.noData.kind === 'scalar' ? grid.noData.value : null
    assert.equal(marker, ref.noData, name)
    assert.equal(bands[0]?.scale ?? 1, ref.scale, name)
    assert.equal(bands[0]?.offset ?? 0, ref.offset, name)
    const affine: number[] = [...corner]
    if (point) {
      affine[2] = corner[2] + corner[0] / 2
      affine[5] = corner[5] + corner[4] / 2
    }
    for (const [i, n] of affine.entries())
      assert.ok(Math.abs((grid.pixelToWorld[i] ?? NaN) - n) <= 1e-10, name)
    const view = ds.createView({
      spatialDimensions: ['x', 'y'],
      nonSpatial: [],
      sourceBands: [0],
      levelId: primaryLevelId,
    })
    const mask = new Uint8Array(width * height)
    const stride = ref.type === 'float64' ? 8 : ref.type === 'int16' ? 2 : 4
    const plane = new DataView(new ArrayBuffer(mask.length * stride))
    let count = 0
    for await (const tile of view.readPixelRegion({ region: { x: 0, y: 0, width, height } })) {
      try {
        assert.equal(tile.sampleType, ref.type, name)
        for (let y = 0; y < tile.height; y++)
          for (let x = 0; x < tile.width; x++) {
            const value = tile.data[y * tile.rowStrideElements + x]
            assert(typeof value === 'number', name)
            const index = (tile.y + y) * width + tile.x + x
            assert.equal(mask[index], 0, name)
            mask[index] = value === marker ? 1 : 255
            switch (ref.type) {
              case 'int16':
                plane.setInt16(index * stride, value, true)
                break
              case 'int32':
                plane.setInt32(index * stride, value, true)
                break
              case 'float32':
                plane.setFloat32(index * stride, value, true)
                break
              case 'float64':
                plane.setFloat64(index * stride, value, true)
                break
            }
            count++
          }
      } finally {
        tile.release()
      }
    }
    assert.equal(count, mask.length, name)
    // The temporary 1 distinguishes a missing sample from an unread cell.
    for (let i = 0; i < mask.length; i++) if (mask[i] === 1) mask[i] = 0
    assert.equal(
      createHash('sha256').update(new Uint8Array(plane.buffer)).update(mask).digest('hex'),
      ref.expected,
      name,
    )
    cells += count
  } finally {
    await doc.close?.()
  }
}
console.log(`Verified ${references.length} grids and ${cells} samples against Rasterio.`)
