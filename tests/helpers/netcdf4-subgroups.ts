import type { GeoPixelRegion, GeoRasterDataset } from '../../src/geo/contracts.ts'
import { geoNetCdf4Reader } from '../../src/geo/readers/netcdf4.ts'
import { BlobSource, type ImageSource } from '../../src/source.ts'
import { digest } from './tiled-oracle.ts'

// netCDF4 1.7.5.1.post1 and h5py 3.16.0. See docs/netcdf-cf.md for
// the point coordinate checks and the exact byte order of each digest.
export const subgroupFiles = [
  {
    name: 'cf_dimsindiff_4326.nc',
    input: 'e9f35ad9134cee5455b68568b6872dd7ec6fe2850ada71ec220ad879debd6681',
    dataset: '/data/temp',
    storageOffset: 8296,
    mappingPath: '/crs',
    dimensions: [
      {
        scale: '/lat',
        coordinate: '/dims/lat',
        standard_name: 'longitude',
      },
      {
        scale: '/lon',
        coordinate: '/dims/lon',
      },
    ],
  },
  {
    name: 'cf_nasa_4326.nc',
    input: '1e2f81ce54db2e36806e1554f687278d79b54685b34b4de2bcfe87a4dfabc09f',
    dataset: '/science/grids/data/temp',
    storageOffset: 8321,
    mappingPath: '/science/grids/data/crs',
    dimensions: [
      {
        scale: '/latitude',
        coordinate: '/science/grids/data/latitude',
      },
      {
        scale: '/longitude',
        coordinate: '/science/grids/data/longitude',
      },
    ],
  },
] as const

const windows = [
  {
    x: 2,
    y: 5,
    width: 5,
    height: 3,
    hash: '651ff530c885fdcbf01341987c94924ae2095ad4064526c68c583c99b0c4c575',
  },
  {
    x: 10,
    y: 14,
    width: 1,
    height: 1,
    hash: '669c73176d4d15ec8ebef7062620479a12a8818fc2c38fc509d819b1ef62502c',
  },
  {
    x: 0,
    y: 0,
    width: 1,
    height: 1,
    hash: 'd9f314dda130e20ac054736c816382e279ff802f60f47c3a6729cc76870c6c9f',
  },
  {
    x: 8,
    y: 13,
    width: 3,
    height: 2,
    hash: 'b5893391e56003bf43c8a97201274f628ce9a09abf0c1c30af52f44597b0414f',
  },
  {
    x: 0,
    y: 0,
    width: 11,
    height: 15,
    hash: '211dde8a9b255b79fa3aa47f7cb1f710273b62165ef6828d7ba959ac1de35d54',
  },
] as const

export async function readSubgroupWindow(dataset: GeoRasterDataset, region: GeoPixelRegion) {
  const {
    primaryLevelId,
    spatialDimensions: { x, y },
    sampleType,
  } = dataset.descriptor
  const view = dataset.createView({
    levelId: primaryLevelId,
    sourceBands: [0],
    spatialDimensions: [x.id, y.id],
    nonSpatial: [],
  })
  const values = new Float64Array(region.width * region.height)
  const seen = new Uint8Array(values.length)
  for await (const tile of view.readPixelRegion({ region })) {
    try {
      if (
        sampleType === 'float64'
          ? !(tile.data instanceof Float64Array)
          : !(tile.data instanceof Int16Array)
      )
        throw Error('Unexpected NetCDF-4 tile type')
      for (let j = 0; j < tile.height; j++) {
        const start = (tile.y + j - region.y) * region.width + tile.x - region.x
        for (let i = 0; i < tile.width; i++) {
          if (seen[start + i] !== 0) throw Error('Overlapping or out-of-range region')
          seen[start + i] = 1
          values[start + i] = Number(tile.data[j * tile.rowStrideElements + i])
        }
      }
    } finally {
      tile.release()
    }
  }
  if (seen.includes(0)) throw Error('Incomplete NetCDF-4 window')
  return values
}

export async function checkSubgroupFile(ref: (typeof subgroupFiles)[number], file: Blob) {
  if ((await digest(new Uint8Array(await file.arrayBuffer()))) !== ref.input)
    throw Error('NetCDF-4 fixture hash mismatch')
  const raw = new BlobSource(file)
  const reads: { start: number; end: number }[] = []
  const source: ImageSource = {
    size: raw.size,
    read(start, length, options) {
      reads.push({ start, end: start + length })
      return raw.read(start, length, options)
    },
  }
  const doc = await geoNetCdf4Reader.open({ primary: { id: ref.input, name: ref.name, source } })
  try {
    const ds = await doc.openDataset(ref.dataset)
    const {
      grid,
      bands,
      spatialReference: crs,
      formatEvidence: evidence,
      diagnostics,
    } = ds.descriptor
    const band = bands[0]
    if (
      doc.datasets.length !== 1 ||
      grid.width !== 11 ||
      grid.height !== 15 ||
      grid.pixelRegistration !== 'pixel-is-point' ||
      band?.unit !== 'K' ||
      band.dataType !== 'float64' ||
      band.noData !== -9999 ||
      grid.noData.kind !== 'scalar' ||
      grid.noData.value !== -9999 ||
      crs.code !== '4326' ||
      crs.authority !== 'EPSG' ||
      crs.state !== 'incomplete' ||
      crs.evidence[0]?.locator !== ref.dataset ||
      evidence?.gridMappingPath !== ref.mappingPath ||
      JSON.stringify(evidence.dimensions) !== JSON.stringify(ref.dimensions) ||
      diagnostics.some(
        (d) => d.code === 'netcdf-coordinate-name-conflict' && d.path === '/dims/lat',
      ) !==
        'standard_name' in ref.dimensions[0]
    )
      throw Error('Unexpected NetCDF-4 paths, mask, axis labels or CRS')
    const [a, b, c, d, e, f] = grid.pixelToWorld
    if (a !== 4 || b !== 0 || c !== -50 || d !== 0 || e !== 60 / 14 || f !== -30)
      throw Error('Unexpected point registration')
    const coordinates = new Uint8Array(4 * (grid.height + grid.width))
    const points = new DataView(coordinates.buffer)
    for (let y = 0; y < grid.height; y++) points.setFloat32(4 * y, f + e * y, true)
    for (let x = 0; x < grid.width; x++) points.setFloat32(4 * (grid.height + x), c + a * x, true)
    if (
      (await digest(coordinates)) !==
      'f49ca1e14b5764be6dd2f36a6d838613ffd877407f1d9ccd6de41feb5fa879a8'
    )
      throw Error('Latitude or longitude center mismatch')
    for (const { hash, ...region } of windows) {
      reads.length = 0
      const values = await readSubgroupWindow(ds, region)
      const start = ref.storageOffset + 8 * (region.y * grid.width + region.x)
      const end = start + 8 * ((region.height - 1) * grid.width + region.width)
      if (!reads.length || reads.some((r) => r.start < start || r.end > end))
        throw Error('NetCDF-4 read outside selected row span')
      const bytes = new Uint8Array(values.length * 9)
      const view = new DataView(bytes.buffer)
      for (let i = 0; i < values.length; i++) {
        const value = values[i] ?? NaN
        view.setFloat64(i * 8, value, true)
        bytes[values.length * 8 + i] = Number(value !== band.noData)
      }
      if ((await digest(bytes)) !== hash)
        throw Error(`${ref.name} window mismatch at ${region.x},${region.y}`)
    }
  } finally {
    await doc.close?.()
  }
}
