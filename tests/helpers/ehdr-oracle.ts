import { ehdrReader } from '../../src/geo/readers/ehdr.ts'
import type { ScientificOpenContext } from '../../src/scientific/reader.ts'
import { scalarNoData, usableScalar } from '../../src/scientific/scalar-no-data.ts'
import { BlobSource } from '../../src/source.ts'
import { digest } from './tiled-oracle.ts'

// Rasterio 1.5.2 with GDAL 3.12.2. See docs/geo-terrain-grids.md.
export const ehdrReferences = [
  {
    name: 'ehdr10.bil',
    inputs: {
      'ehdr10.bil': '2948a486a508d43d7f9ec1cdc695496a552e4ff0efb6d4a7204047929f8a001b',
      'ehdr10.hdr': 'cdb0d6c1b4ea74c5c725e4287d22b4d1f7b9e0e61fb4d75a9410b789c1e8e6e5',
    },
    width: 321,
    height: 2,
    order: 'big-endian',
    affine: [2500.0, 0.0, -17973801.662435, 0.0, -2500.0, 2046811.701239],
    first: [-17972551.662435, 2045561.701239],
    last: [-17172551.662435, 2043061.701239],
    hasCrs: false,
    windows: [
      {
        x: 0,
        y: 0,
        width: 321,
        height: 2,
        expected: '17ee78b093749218425d909658d40e503dedf29911125c8bbb53c91bcbd44f45',
      },
      {
        x: 0,
        y: 0,
        width: 3,
        height: 1,
        expected: 'f2d4a34e0c54da7455bc103dd41f8e15a9a716e6cf4e4ed9b7cf9bea3053027e',
      },
      {
        x: 206,
        y: 0,
        width: 5,
        height: 2,
        expected: '597a13ec9b635ee057ba5335e616990271e2fd69d879639a9dd27636dd6acb54',
      },
      {
        x: 317,
        y: 0,
        width: 4,
        height: 2,
        expected: '828cefeaa9df19456e865c77109b70a54382627cc950b08edae27c97b4d8847f',
      },
      {
        x: 320,
        y: 1,
        width: 1,
        height: 1,
        expected: 'f69ceaaffec7a378cf4fb79435a0cc25f52c623d81bc0ab75cd7d0bba3d05e62',
      },
    ],
  },
  {
    name: 'float32.bil',
    inputs: {
      'float32.bil': '3b9d7c7142c29a46eee2e83e97da9ad53f008357eb726feccd42b45bd6b858b0',
      'float32.hdr': '1236c23e3b8bb28c64dd71cd44a804799cd4357e075fd9e227597ddc032cbc1d',
      'float32.prj': '34a51f15e65ac57294095fa870aa15baefab803d77cf0915addd4b2a7b062199',
    },
    width: 20,
    height: 20,
    order: 'little-endian',
    affine: [60.0, 0.0, 440720.0, 0.0, -60.0, 3751320.0],
    first: [440750.0, 3751290.0],
    last: [441890.0, 3750150.0],
    hasCrs: true,
    windows: [
      {
        x: 0,
        y: 0,
        width: 20,
        height: 20,
        expected: '88f23da2119b1e8e95594232e69980a0715fec2c0ab276435438cf8aae5967ab',
      },
      {
        x: 0,
        y: 0,
        width: 3,
        height: 1,
        expected: '170c12d707dbdbd00314ddf7dfa88526f74b8c4948dac29cdaef41dcb8d2ca72',
      },
      {
        x: 0,
        y: 0,
        width: 5,
        height: 2,
        expected: '76cb7120014a7084212f450b1bad70dd20cfc46b1da70f509e6e99a4e00e3375',
      },
      {
        x: 16,
        y: 18,
        width: 4,
        height: 2,
        expected: 'a45fc8b36cdcfccd9ba1355f8f83770bb6ee47b05f3c22b2fe4991b182931765',
      },
      {
        x: 19,
        y: 19,
        width: 1,
        height: 1,
        expected: '6b9c277b74233229f025b246b9e291c779fb316bb895189fe25c48a027081a9b',
      },
    ],
  },
] as const

export async function verifyEhdr(
  ref: (typeof ehdrReferences)[number],
  files: ReadonlyMap<string, Blob>,
) {
  for (const [name, hash] of Object.entries(ref.inputs)) {
    const file = files.get(name)
    if (!file || (await digest(new Uint8Array(await file.arrayBuffer()))) !== hash)
      throw Error(`EHdr input hash: ${name}`)
  }
  const primary = files.get(ref.name)
  if (!primary) throw Error('Missing EHdr primary')
  const source = new BlobSource(primary)
  const raw = new DataView(await primary.arrayBuffer())
  const reads: number[][] = []
  const context: ScientificOpenContext = {
    primary: {
      id: ref.name,
      name: ref.name,
      source: {
        size: primary.size,
        async read(pos, length, options) {
          reads.push([pos, length])
          return source.read(pos, length, options)
        },
      },
    },
    companions: {
      async resolve(request) {
        if (request.kind !== 'relative-name') throw Error('Expected EHdr sidecar name')
        const name = request.name,
          file = files.get(name)
        return file ? { name, id: name, source: new BlobSource(file) } : undefined
      },
    },
  }
  if (!(await ehdrReader.probe(context)).confidence) throw Error('Missing EHdr probe')
  const doc = await ehdrReader.open(context)
  const ds = await doc.openDataset('grid')
  const { grid, spatialReference, levels, bands, sampleType, primaryLevelId } = ds.descriptor
  if (
    reads.length ||
    grid.width !== ref.width ||
    grid.height !== ref.height ||
    sampleType !== 'float32' ||
    bands.length !== 1 ||
    grid.noData.kind !== 'none' ||
    bands[0]?.noData !== undefined ||
    grid.pixelRegistration !== 'pixel-is-area' ||
    levels[0]?.storage?.byteOrder !== ref.order ||
    spatialReference.state !== (ref.hasCrs ? 'incomplete' : 'unknown') ||
    spatialReference.coordinateSystemType !== (ref.hasCrs ? 'projected' : 'unknown') ||
    spatialReference.code !== undefined ||
    ref.affine.some((v, i) => grid.pixelToWorld[i] !== v)
  )
    throw Error('EHdr grid metadata or eager read')
  const [a, b, c, d, e, f] = grid.pixelToWorld
  for (const [x, y, target] of [
    [0.5, 0.5, ref.first],
    [ref.width - 0.5, ref.height - 0.5, ref.last],
  ] as const) {
    if (a * x + b * y + c !== target[0] || d * x + e * y + f !== target[1])
      throw Error('EHdr pixel center')
  }
  const missing = scalarNoData(ds.scientificDataset.descriptor, 0)
  const view = ds.createView({
    levelId: primaryLevelId,
    spatialDimensions: ['x', 'y'],
    nonSpatial: [],
    sourceBands: [0],
  })
  for (const { expected, ...region } of ref.windows) {
    reads.length = 0
    const n = region.width * region.height,
      output = new Uint8Array(n * 5)
    const values = new DataView(output.buffer)
    let count = 0
    for await (const tile of view.readPixelRegion({ region })) {
      try {
        if (
          !(tile.data instanceof Float32Array) ||
          tile.x !== region.x ||
          tile.width !== region.width ||
          tile.y !== region.y + count / region.width
        )
          throw Error('Unexpected EHdr output layout')
        for (let row = 0; row < tile.height; row++)
          for (let x = 0; x < tile.width; x++) {
            const value = tile.data[row * tile.rowStrideElements + x]
            const pos = 4 * ((tile.y + row) * ref.width + tile.x + x)
            if (
              value === undefined ||
              !Object.is(value, raw.getFloat32(pos, ref.order === 'little-endian'))
            )
              throw Error('Incorrect EHdr float32 sample')
            values.setFloat32(4 * count, value, true)
            output[n * 4 + count++] = usableScalar(value, missing) ? 255 : 0
          }
      } finally {
        tile.release()
      }
    }
    if (n !== count || (await digest(output)) !== expected)
      throw Error('EHdr sample or mask mismatch')
    const spans =
      region.width === ref.width
        ? [[0, 4 * n]]
        : Array.from({ length: region.height }, (_, i) => [
            4 * ((region.y + i) * ref.width + region.x),
            region.width * 4,
          ])
    if (JSON.stringify(spans) !== JSON.stringify(reads))
      throw Error('EHdr read outside requested window')
  }
  return ref.width * ref.height
}
