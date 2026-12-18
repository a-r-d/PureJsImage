import { geoNetCdf4Reader } from '../../src/geo/readers/netcdf4.ts'
import { rasterSampleBytes } from '../../src/raster.ts'
import type { ScientificDataset, ScientificPlaneReadRequest } from '../../src/scientific/dataset.ts'
import { readRasterSample } from '../../src/scientific/samples.ts'
import { BlobSource, type ImageSource } from '../../src/source.ts'
import { digest } from './tiled-oracle.ts'

export const legacyHash = 'e26bf7b74caee704c7420b4b983d27c3717e739652e5a8ac0c8f2a52c16d073e'

export async function legacyPlane(
  ds: ScientificDataset,
  q: ScientificPlaneReadRequest & {
    x: number
    y: number
    width: number
    height: number
  },
) {
  const { sampleType } = ds.descriptor
  const size = rasterSampleBytes(sampleType)
  const bytes = new Uint8Array(q.width * q.height * size)
  const seen = new Uint8Array(q.width * q.height)
  for await (const block of ds.readPlane(q)) {
    const x = block.x - q.x,
      y = block.y - q.y
    if (
      x < 0 ||
      y < 0 ||
      x + block.width > q.width ||
      y + block.height > q.height ||
      block.format.sampleType !== sampleType ||
      block.format.channels !== 1
    )
      throw Error('Invalid NetCDF-4 block')
    for (let j = 0; j < block.height; j++) {
      const offset = (y + j) * q.width + x
      const row = block.data.subarray(j * block.stride, j * block.stride + block.width * size)
      if (
        row.length !== block.width * size ||
        seen.subarray(offset, offset + block.width).includes(1)
      )
        throw Error('Short or repeated NetCDF-4 row')
      seen.fill(1, offset, offset + block.width)
      bytes.set(row, offset * size)
    }
  }
  if (seen.includes(0)) throw Error('Incomplete NetCDF-4 plane')
  const view = new DataView(bytes.buffer)
  const values = Array.from(seen, (_, i) => readRasterSample(bytes, view, i * size, sampleType))
  return { bytes, values }
}

// The digest recipe and independent netCDF4 and h5py versions are in docs/netcdf-cf.md.
export async function checkLegacyRecords(file: Blob) {
  if ((await digest(new Uint8Array(await file.arrayBuffer()))) !== legacyHash)
    throw Error('Unexpected legacy NetCDF-4 file')
  const raw = new BlobSource(file)
  const reads: { start: number; end: number }[] = []
  const source: ImageSource = {
    size: raw.size,
    read(start, length, options) {
      reads.push({ start, end: start + length })
      return raw.read(start, length, options)
    },
  }
  const ctx = { primary: { id: legacyHash, name: 'legacy.nc', source } }
  if (!(await geoNetCdf4Reader.probe(ctx)).confidence) throw Error('NetCDF-4 probe failed')
  const doc = await geoNetCdf4Reader.open(ctx)
  try {
    const arrays = doc.pixelSpace
    if (doc.datasets.length || arrays?.datasets.length !== 83)
      throw Error('Expected 83 pixel arrays')
    // h5py reports two adjacent 32-byte chunks and one contiguous 64-byte array.
    const cases = [
      {
        id: 'ir24',
        y: 0,
        height: 2,
        start: 162078,
        offset: 162110,
        length: 32,
        expected: [631980, 631960, 631940, 632380, 632360, 632340],
      },
      {
        id: 'd24',
        y: 1,
        height: 1,
        start: 63710,
        offset: 63750,
        length: 24,
        expected: [-2910, -2920, -2930],
      },
    ]
    for (const c of cases) {
      const ds = await arrays.openDataset(c.id)
      reads.length = 0
      const { values } = await legacyPlane(ds, {
        displayAxes: ['D4', 'D2'],
        fixedIndices: c.id === 'ir24' ? [{ axisId: 'Dr', index: 1 }] : [],
        x: 1,
        y: c.y,
        width: 3,
        height: c.height,
      })
      const payload = reads.filter((r) => r.start < c.start + 64 && r.end > c.start)
      if (
        values.join() !== c.expected.join() ||
        payload.length !== 1 ||
        payload[0]?.start !== c.offset ||
        payload[0].end !== c.offset + c.length
      )
        throw Error(`Unexpected ${c.id} values or window reads`)
    }

    const manifest: string[] = []
    const samples = new Uint8Array(4548)
    const mask = new Uint8Array(1154)
    const markers = new Uint8Array(83 * 8)
    const markerView = new DataView(markers.buffer)
    let byte = 0,
      cell = 0
    for (const { id } of arrays.datasets) {
      const ds = await arrays.openDataset(id)
      const { axes, sampleType, noDataValue, metadata, spatialReference } = ds.descriptor
      const x = axes.at(-1),
        y = axes.at(-2),
        z = axes.length === 3 ? axes[0] : undefined
      if (!x || !y || noDataValue === undefined || spatialReference)
        throw Error(`Unexpected geometry for ${id}`)
      const dimensions = axes.map((a) => {
        if (
          !a.name ||
          a.unit ||
          a.calibration ||
          a.kind !== 'index' ||
          a.coordinates.type !== 'index'
        )
          throw Error(`Expected index coordinates for ${id}`)
        return { scale: `/${a.name}`, unlimited: a.name === 'Dr' }
      })
      if (JSON.stringify(metadata?.netcdf4) !== JSON.stringify({ path: `/${id}`, dimensions }))
        throw Error(`Incorrect dimension links for ${id}`)
      markerView.setFloat64(manifest.length * 8, noDataValue)
      manifest.push(
        [
          id,
          sampleType,
          ...dimensions.map((d, i) => `${d.scale}=${axes[i]?.length}${d.unlimited ? '*' : ''}`),
        ].join(' '),
      )
      for (let index = 0; index < (z?.length ?? 1); index++) {
        const { bytes, values } = await legacyPlane(ds, {
          displayAxes: [x.id, y.id],
          fixedIndices: z ? [{ axisId: z.id, index }] : [],
          x: 0,
          y: 0,
          width: x.length,
          height: y.length,
        })
        samples.set(bytes, byte)
        byte += bytes.length
        for (const v of values) mask[cell++] = Number(v !== noDataValue)
      }
    }
    if (
      byte !== samples.length ||
      cell !== mask.length ||
      (await digest(new TextEncoder().encode(manifest.join('\n')))) !==
        '84d76b77d52b0a61ae01a8a0673a035d3d96a0b67189460c9b8e0049cba2fe2b' ||
      (await digest(samples)) !==
        'ad22b157b9abb0d172bfcb9b3730ada2906d25d7e5f80602339873a5e5893f71' ||
      (await digest(mask)) !== '4b356e31536d97b1cecb0fa8207cd6c786e76df6d0d083758033f2d20ceb33f3' ||
      (await digest(markers)) !== 'd345fb09b55ade3f36b4cacd4ca052ba4cfb5e4aeef36caf3ec254ba4b6e353d'
    )
      throw Error('Legacy NetCDF-4 metadata, samples or masks differ from netCDF4')
  } finally {
    await doc.close?.()
  }
}
