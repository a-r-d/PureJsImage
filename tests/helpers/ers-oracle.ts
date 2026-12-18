import { ersReader } from '../../src/geo/readers/ers.ts'
import type { ScientificOpenContext } from '../../src/scientific/reader.ts'
import { scalarNoData, usableScalar } from '../../src/scientific/scalar-no-data.ts'
import { BlobSource } from '../../src/source.ts'
import { demBytes, demLabel, rgbLabel, rgbRows } from './ers.ts'
import { digest } from './tiled-oracle.ts'

// Rasterio 1.5.2 with GDAL 3.12.2. See docs/geo-terrain-grids.md.
export const ersReferences = [
  {
    name: '8s.ers',
    inputs: {
      '8s.ers': '025c441e61c5e862b5c9280f5bcd22cdafa0dda887ebd76ead2263e6cb930fde',
      '8s': 'f2b5802b3d035296b7550ac3d5e068d0979ac02d465cfe6b8823380597aaedd1',
    },
    width: 10,
    height: 10,
    names: ['Red', 'Green', 'Blue'],
    type: 'int8',
    order: 'little-endian',
    offset: 0,
    affine: [0.75, 0, 484875.8624312998, 0, -0.75, 3620515.084881],
    first: [484876.2374312998, 3620514.709881],
    last: [484882.9874312998, 3620507.959881],
    epsg: 26711,
    datum: 'NAD27',
    noData: null,
    windows: [
      {
        x: 0,
        y: 0,
        width: 10,
        height: 10,
        bands: [0, 1, 2],
        expected: '80386b26516f050f6e61f6ba87e061c0c5a0d0f759b446af7f19051cf6303560',
      },
      {
        x: 2,
        y: 3,
        width: 5,
        height: 3,
        bands: [2, 0],
        expected: '1fa00305a66e636012d089dc6957370eff78a0f493b03ef0222744cfdf097e7e',
      },
      {
        x: 6,
        y: 8,
        width: 4,
        height: 2,
        bands: [2, 0],
        expected: '30b96b8fed6336a78088e58bc4db0e5d20b0905b7f6fd553025f5f9458c4d1b0',
      },
      {
        x: 0,
        y: 0,
        width: 1,
        height: 1,
        bands: [0, 1, 2],
        expected: 'd5655c06de3a71462dd1c4c4db5d562e613abf885a87f9ab3d5832e9bd308656',
      },
      {
        x: 9,
        y: 9,
        width: 1,
        height: 1,
        bands: [1],
        expected: 'fc5c2283015b212d975b85e56b2a75aac4b50bd5aba30cbe74f62857c380bd47',
      },
    ],
  },
  {
    name: 'ers_dem.ers',
    inputs: {
      'ers_dem.ers': '6b8fd86b114999795fa9c36b9043866a87b02e4b7fad23a4fb5ac74f5b61e682',
      ers_dem: 'b85c6aec6c4aefc2d0df2793c811c660dbcafd3f52e4252c22d01fa6e96db3df',
    },
    width: 30,
    height: 36,
    names: ['9secDEM'],
    type: 'float32',
    order: 'big-endian',
    offset: 512,
    affine: [0.025, 0, 143.59625, 0, -0.025, -39.38125000003],
    first: [143.60875, -39.39375000003],
    last: [144.33375, -40.26875000003],
    epsg: null,
    datum: 'GDA94',
    noData: -9999,
    windows: [
      {
        x: 0,
        y: 0,
        width: 30,
        height: 36,
        bands: [0],
        expected: 'a21186881361b8bd6b743674bc8038281c70cd483ac8cf094f9abcf825f8e191',
      },
      {
        x: 10,
        y: 14,
        width: 5,
        height: 3,
        bands: [0],
        expected: '44cd6058d198fc97e5725e55dd353b01b07077e9da3eaf8bf570a32aef61f39d',
      },
      {
        x: 26,
        y: 34,
        width: 4,
        height: 2,
        bands: [0],
        expected: 'ddc5f17d505f1304b693af67114f8b7365d49ba1f9877edf069477853ecf9f4a',
      },
      {
        x: 0,
        y: 0,
        width: 1,
        height: 1,
        bands: [0],
        expected: 'd3343da9eecf5032424be6a50e6816f9ff13f90cac1857bc75f48b1f57c5bec8',
      },
      {
        x: 29,
        y: 35,
        width: 1,
        height: 1,
        bands: [0],
        expected: 'd3343da9eecf5032424be6a50e6816f9ff13f90cac1857bc75f48b1f57c5bec8',
      },
    ],
  },
] as const
const examples = [
  {
    name: 'signed.ers',
    inputs: {
      'signed.ers': '92d60ec68b7deea5d9dbc904ae9d105b53f1dc7dca0d4d0a8f5c8d529a09f250',
      signed: 'a4e4e3d4284bb1feb5101dd4e8b00c0de4fa4c08455e47301688a2aa1b643eea',
    },
    width: 3,
    height: 2,
    names: ['Red', 'Green', 'Blue'],
    type: 'int8',
    order: 'little-endian',
    offset: 0,
    affine: [0.5, 0, 400000, 0, -2, 3500000],
    first: [400000.25, 3499999],
    last: [400001.25, 3499997],
    epsg: 26711,
    datum: 'NAD27',
    noData: null,
    windows: [
      {
        x: 0,
        y: 0,
        width: 3,
        height: 2,
        bands: [0, 1, 2],
        expected: '5dc65226c8cab6c671e2aa57632d28d666157ad978cb8d137aec04607ac7572a',
      },
      {
        x: 1,
        y: 0,
        width: 2,
        height: 2,
        bands: [2, 0],
        expected: '65f68e05fedae35baaa073b4f658f1bfdaa690d589267ecfe119766bcd6e8a53',
      },
      {
        x: 1,
        y: 0,
        width: 2,
        height: 2,
        bands: [1],
        expected: '7a5efba749827dee9b2f26a09dfe399d4b0a151556c4396fcb40ddcef4579329',
      },
    ],
  },
  {
    name: 'elevation.ers',
    inputs: {
      'elevation.ers': '2d19f896adb12bdc06b90eda4ae2803b130114ad68353618c4264b957d74ed6b',
      elevation: 'cb2cc899f43c8058b2adfcc4e78b205838ddd17b0ecc1fb332fe1731ffeb0e59',
    },
    width: 3,
    height: 2,
    names: ['Surface'],
    type: 'float32',
    order: 'big-endian',
    offset: 512,
    affine: [0.125, 0, 141.5, 0, -0.25, -38.25833333333333],
    first: [141.5625, -38.38333333333333],
    last: [141.8125, -38.63333333333333],
    epsg: null,
    datum: 'GDA94',
    noData: -9999,
    windows: [
      {
        x: 0,
        y: 0,
        width: 3,
        height: 2,
        bands: [0],
        expected: '22c9d012e4af45b6ed4dd9dff37a37a804b366756992b410aa6bee449d5f9f6e',
      },
      {
        x: 1,
        y: 0,
        width: 2,
        height: 2,
        bands: [0],
        expected: '810b4b81487fe052916fc0b428e7454a25ed5cafbf6e6843d1057112f9d6979e',
      },
    ],
  },
] as const

export async function verifyErsExamples() {
  const blobs = new Map([
    ['signed.ers', new Blob([rgbLabel])],
    ['signed', new Blob([Uint8Array.from(rgbRows)])],
    ['elevation.ers', new Blob([demLabel])],
    ['elevation', new Blob([demBytes()])],
  ])
  for (const ref of examples) await verifyErs(ref, blobs)
}

export async function verifyErs(
  ref: (typeof ersReferences)[number] | (typeof examples)[number],
  files: ReadonlyMap<string, Blob>,
) {
  for (const [name, hash] of Object.entries(ref.inputs)) {
    const file = files.get(name)
    if (!file || (await digest(new Uint8Array(await file.arrayBuffer()))) !== hash)
      throw Error(`Invalid ERS input ${name}`)
  }
  const header = files.get(ref.name)
  const stem = ref.name.slice(0, -4)
  const payload = files.get(stem)
  if (!header || !payload) throw Error('Missing ERS files')
  const source = new BlobSource(payload)
  const raw = new DataView(await payload.arrayBuffer())
  const reads: number[][] = []
  const context: ScientificOpenContext = {
    primary: { id: ref.name, name: ref.name, source: new BlobSource(header) },
    companions: {
      async resolve(request) {
        if (request.kind !== 'relative-name' || request.name !== stem)
          throw Error('Unexpected ERS companion')
        return {
          id: stem,
          source: {
            size: source.size,
            async read(pos, length, options) {
              reads.push([pos, length])
              return source.read(pos, length, options)
            },
          },
        }
      },
    },
  }
  if (!(await ersReader.probe(context)).confidence) throw Error(`ERS probe missed ${ref.name}`)
  const doc = await ersReader.open(context)
  const ds = await doc.openDataset('grid')
  const { grid, spatialReference: crs, levels, bands, sampleType, primaryLevelId } = ds.descriptor
  const rgb = ref.type === 'int8'
  if (
    reads.length ||
    grid.width !== ref.width ||
    grid.height !== ref.height ||
    sampleType !== ref.type ||
    grid.pixelRegistration !== 'pixel-is-area' ||
    levels[0]?.storage?.byteOrder !== ref.order ||
    doc.metadata.headerOffset !== ref.offset ||
    doc.metadata.datum !== ref.datum ||
    bands.length !== ref.names.length ||
    bands.some(
      (b, i) =>
        b.sourceComponentIndex !== i ||
        b.name !== ref.names[i] ||
        b.dataType !== ref.type ||
        b.colorInterpretation !== 'undefined' ||
        b.noData !== (ref.noData ?? undefined),
    ) ||
    (ref.noData === null
      ? grid.noData.kind !== 'none'
      : grid.noData.kind !== 'scalar' || grid.noData.value !== ref.noData) ||
    crs.code !== (ref.epsg ?? undefined) ||
    crs.authority !== (ref.epsg ? 'EPSG' : undefined) ||
    crs.coordinateSystemType !== (ref.epsg ? 'projected' : 'geographic') ||
    crs.horizontalUnit?.name !== (ref.epsg ? 'metre' : 'degree') ||
    crs.applicationAxes.x.name !== (ref.epsg ? 'Easting' : 'Longitude') ||
    crs.applicationAxes.y.name !== (ref.epsg ? 'Northing' : 'Latitude') ||
    ref.affine.some((v, i) => Math.abs(v - (grid.pixelToWorld[i] ?? Infinity)) > 1e-12)
  )
    throw Error(`ERS metadata or eager read ${ref.name}`)
  const [a, b, c, d, e, f] = grid.pixelToWorld
  for (const [x, y, target] of [
    [0.5, 0.5, ref.first],
    [ref.width - 0.5, ref.height - 0.5, ref.last],
  ] as const) {
    if (
      Math.abs(a * x + b * y + c - target[0]) > 1e-12 ||
      Math.abs(d * x + e * y + f - target[1]) > 1e-12
    )
      throw Error('ERS cell center')
  }
  const missing = scalarNoData(ds.scientificDataset.descriptor, 0)
  for (const { expected, bands: sourceBands, ...region } of ref.windows) {
    reads.length = 0
    const view = ds.createView({
      levelId: primaryLevelId,
      spatialDimensions: ['x', 'y'],
      nonSpatial: [],
      sourceBands,
    })
    const n = region.width * region.height * sourceBands.length
    const size = rgb ? 1 : 4
    const buffer = new Uint8Array(n * (size + 1))
    const values = new DataView(buffer.buffer)
    let count = 0
    for await (const tile of view.readPixelRegion({ region })) {
      try {
        if (
          (rgb ? !(tile.data instanceof Int8Array) : !(tile.data instanceof Float32Array)) ||
          tile.x !== region.x ||
          tile.y !== region.y + count / (region.width * sourceBands.length) ||
          tile.width !== region.width ||
          tile.componentCount !== sourceBands.length ||
          tile.sourceBands.length !== sourceBands.length ||
          tile.sourceBands.some((band, i) => band !== sourceBands[i])
        )
          throw Error('Unexpected ERS tile layout')
        for (let row = 0; row < tile.height; row++) {
          let index = row * tile.rowStrideElements
          for (let x = tile.x; x < tile.x + tile.width; x++)
            for (const band of sourceBands) {
              const v = tile.data[index++]
              const pos =
                ref.offset + size * (((tile.y + row) * bands.length + band) * ref.width + x)
              if (
                typeof v !== 'number' ||
                !Object.is(v, rgb ? raw.getInt8(pos) : raw.getFloat32(pos, false))
              )
                throw Error('ERS native sample mismatch')
              if (rgb) values.setInt8(count, v)
              else values.setFloat32(4 * count, v, true)
              buffer[size * n + count++] = usableScalar(v, missing) ? 255 : 0
            }
        }
      } finally {
        tile.release()
      }
    }
    if (count !== n || (await digest(buffer)) !== expected)
      throw Error(`ERS value or mask mismatch ${ref.name}`)
    const spans: number[][] = []
    if (!rgb && region.width === ref.width) {
      for (let i = 0; i < region.height; i += 32)
        spans.push([
          ref.offset + (region.y + i) * ref.width * 4,
          Math.min(32, region.height - i) * ref.width * 4,
        ])
    } else {
      const storedBands = sourceBands.length === 1 ? sourceBands : bands.map((_, i) => i)
      for (let row = region.y; row < region.y + region.height; row++)
        for (const band of storedBands)
          spans.push([
            ref.offset + ((row * bands.length + band) * ref.width + region.x) * size,
            region.width * size,
          ])
    }
    if (JSON.stringify(reads) !== JSON.stringify(spans))
      throw Error(`Unexpected ERS window reads ${ref.name}`)
  }
  return ref.width * ref.height * bands.length
}
