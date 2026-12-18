import type { GeoRasterDataset } from '../../src/geo/contracts.ts'
import { usgsDemReader } from '../../src/geo/readers/usgsdem.ts'
import { BlobSource } from '../../src/source.ts'

// Rasterio 1.5.2 / GDAL 3.12.2. See docs/geo-terrain-grids.md.
export const demReference = {
  name: 'record_1025_ending_with_linefeed.dem',
  input: '8bccd259145f44e1741409e9de885a19e98f121d479470c4e870e62309c091c2',
  windows: [
    {
      x: 0,
      y: 0,
      width: 1024,
      height: 3,
      expected: '5649bcb7eff455fdfbbfd71d05a45fd7bfb0ae6d761bafb7d0b679ba93c2ffd1',
    },
    {
      x: 407,
      y: 0,
      width: 5,
      height: 3,
      expected: '64cfe933cb1d38455bc8f375ef58dd3fe9325cc79b3619f17a603553aea2e28c',
    },
    {
      x: 957,
      y: 1,
      width: 67,
      height: 2,
      expected: '7241b61b58cf1ff7e2c729cbb4e8d69a76dc61be38c8638dd433c3cc4d217808',
    },
    {
      x: 0,
      y: 0,
      width: 1,
      height: 1,
      expected: 'a338479d6835c78deab712c919bcedaaf7821ccceb3a3e03d33efeb5a423f10d',
    },
    {
      x: 1023,
      y: 2,
      width: 1,
      height: 1,
      expected: 'ccbe8b97cafaa6525ed5d67b5b0eab41d7f4a1e0424e73eac5df2b02e15ae34d',
    },
    {
      x: 252,
      y: 0,
      width: 3,
      height: 2,
      expected: '8fbc1526232d5084eacf1dd6b13f4cc4c586469c2f971abe5476cb9bfee29aea',
    },
  ],
} as const
async function digest(data: Uint8Array<ArrayBuffer>) {
  const result = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(result), (n) => n.toString(16).padStart(2, '0')).join('')
}

export async function demWindow(
  ds: GeoRasterDataset,
  region: { x: number; y: number; width: number; height: number },
  signal?: AbortSignal,
) {
  const { width, height, x, y } = region
  const samples = new Int16Array(width * height)
  const view = ds.createView({
    levelId: ds.descriptor.primaryLevelId,
    spatialDimensions: ['x', 'y'],
    sourceBands: [0],
    nonSpatial: [],
  })
  let next = x
  for await (const t of view.readPixelRegion({ region, ...(signal ? { signal } : {}) })) {
    try {
      if (
        !(t.data instanceof Int16Array) ||
        t.componentCount !== 1 ||
        t.x !== next ||
        t.y !== y ||
        t.height !== height ||
        t.width < 1 ||
        t.x + t.width > x + width
      )
        throw Error('Unexpected DEM window')
      for (let j = 0; j < height; j++)
        samples.set(
          t.data.subarray(j * t.rowStrideElements, j * t.rowStrideElements + t.width),
          width * j + t.x - x,
        )
      next += t.width
    } finally {
      t.release()
    }
  }
  if (next !== x + width) throw Error('Incomplete DEM window')
  return samples
}

export async function verifyDem(file: Blob) {
  if ((await digest(new Uint8Array(await file.arrayBuffer()))) !== demReference.input)
    throw Error('DEM checksum mismatch')
  const blob = new BlobSource(file)
  const reads: number[][] = []
  const source = {
    size: blob.size,
    async read(offset: number, length: number) {
      reads.push([offset, length])
      return blob.read(offset, length)
    },
  }
  const context = { primary: { id: 'dem', name: demReference.name, source } }
  if (!(await usgsDemReader.probe(context)).confidence) throw Error('DEM probe')
  reads.length = 0
  const doc = await usgsDemReader.open(context)
  if (reads.some(([o, n]) => o === undefined || n === undefined || o + n > 1025))
    throw Error('DEM open read profiles')
  const ds = await doc.openDataset('grid')
  const { grid, bands, spatialReference, sampleType } = ds.descriptor
  if (
    grid.width !== 1024 ||
    grid.height !== 3 ||
    sampleType !== 'int16' ||
    bands.length !== 1 ||
    grid.pixelRegistration !== 'pixel-is-point' ||
    grid.noData.kind !== 'scalar' ||
    grid.noData.value !== -32767 ||
    bands[0]?.noData !== -32767 ||
    bands[0].unit !== 'm' ||
    bands[0].colorInterpretation !== 'elevation' ||
    spatialReference.authority !== 'EPSG' ||
    spatialReference.code !== 26711 ||
    [1.171875, 0, 440720.5859375, 0, -600, 3751200].some((v, i) => grid.pixelToWorld[i] !== v)
  )
    throw Error('DEM registration, units or no-data marker')
  for (const { expected, ...region } of demReference.windows) {
    reads.length = 0
    const samples = await demWindow(ds, region)
    let pos = 1025 * (1 + region.x)
    for (const [offset, length] of reads) {
      if (offset !== pos || !length || length % 1025 !== 0 || length > 64 * 1025)
        throw Error('Unexpected DEM source span')
      pos += length
    }
    if (pos !== (1 + region.x + region.width) * 1025) throw Error('Incomplete DEM profile read')
    const data = new Uint8Array(3 * samples.length)
    const v = new DataView(data.buffer)
    for (const [i, n] of samples.entries()) {
      v.setInt16(2 * i, n, true)
      data[2 * samples.length + i] = n === -32767 ? 0 : 255
    }
    if ((await digest(data)) !== expected) throw Error('DEM elevation or mask mismatch')
  }
  return grid.width * grid.height
}
