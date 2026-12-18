import type { GeoPixelRegion } from '../../src/geo/contracts.ts'
import { irisReader } from '../../src/geo/readers/iris.ts'
import { BlobSource, type ImageSource } from '../../src/source.ts'
import { digest } from './tiled-oracle.ts'

// Rasterio 1.5.2 / GDAL 3.12.2 checked against the stored byte codes.
// The combined hashes include Vaisala's code 0 correction. See docs/geo-iris.md.
export const irisReferences = [
  {
    width: 260,
    height: 262,
    source: '83956d21e677291b367c252ebfff8193d27d85a3834a1d7ff6b483ab283a4dbb',
    transform: [
      1370.4262934055005, 0, 16435.710572536977, 0, -1357.6498545706272, 5289829.672729362,
    ],
    valuesAndMask: '5c4fa6d041bd307335599e781c833485502b4886c3b79e16b07c007768f75854',
    valid: 18428,
    windows: [
      {
        x: 102,
        y: 111,
        width: 5,
        height: 3,
        hash: '82de59b53e1e21507db08311d1845b52fcfea8838141bbc5fd6195f762c840b4',
      },
      {
        x: 59,
        y: 194,
        width: 5,
        height: 3,
        hash: '110964921d5983d455f0bae52595014d1bc4e8998855d0914d35f1bd6f728d75',
      },
      {
        x: 232,
        y: 85,
        width: 5,
        height: 3,
        hash: '4c0015348d7316ec6f89a23012aab246de556eb5ee5e3e38f2bd676f4dd0a947',
      },
      {
        x: 255,
        y: 259,
        width: 5,
        height: 3,
        hash: '82de59b53e1e21507db08311d1845b52fcfea8838141bbc5fd6195f762c840b4',
      },
      {
        x: 0,
        y: 0,
        width: 3,
        height: 2,
        hash: '1b2ca8360047e2aba567878f3456ffa44a450e4a1d180b3d03d3c420d59f9c9f',
      },
    ],
  },
  {
    width: 17,
    height: 19,
    source: '3f4ad1022cdfbf7e6ae34e674d95818b6cea4c2760a82e22facd56effdefb273',
    transform: [
      793.5034815145191, 0, 1327594.3448019568, 0, -878.9924846049398, 4167660.1796174413,
    ],
    valuesAndMask: '9ca1a94afd1525b5c417475e0204c89a25c21f74e8918ce44bf16518c8b4bcd2',
    valid: 320,
    windows: [
      {
        x: 0,
        y: 18,
        width: 2,
        height: 1,
        hash: '92da3bf15a27a18d92235524cbc8af60eb78feb14e6b68e4dc5804b5da35e89d',
      },
      {
        x: 15,
        y: 3,
        width: 2,
        height: 2,
        hash: '721ceb11d4cd267f2a49be71c3ee0255dd9cce286615bfd07c42580209176f47',
      },
    ],
  },
] as const

export async function checkIris(file: Blob, ref: (typeof irisReferences)[number]) {
  if ((await digest(new Uint8Array(await file.arrayBuffer()))) !== ref.source)
    throw Error('IRIS fixture hash mismatch')
  const input = new BlobSource(file)
  const reads: { start: number; length: number }[] = []
  const source: ImageSource = {
    size: input.size,
    read(start, length, options) {
      reads.push({ start, length })
      return input.read(start, length, options)
    },
  }
  const context = { primary: { id: ref.source, name: 'iristest.dat', source } }
  if (!(await irisReader.probe(context)).confidence) throw Error('IRIS probe failed')
  reads.length = 0
  const doc = await irisReader.open(context)
  try {
    const ds = await doc.openDataset('grid')
    const { grid, primaryLevelId, spatialReference, bands, formatEvidence } = ds.descriptor
    if (reads.length !== 1 || reads[0]?.start !== 0 || reads[0]?.length !== 640)
      throw Error('Expected a header-only open')
    if (
      grid.width !== ref.width ||
      grid.height !== ref.height ||
      grid.pixelRegistration !== 'unknown' ||
      grid.noData.kind !== 'scalar' ||
      grid.noData.value !== -9999 ||
      bands[0]?.unit !== 'dBZ' ||
      bands[0].noData !== -9999 ||
      formatEvidence?.heightAboveReferenceMetres !== 1000 ||
      formatEvidence?.radiusMetres !== 6371000 ||
      spatialReference.coordinateSystemType !== 'projected' ||
      spatialReference.code !== undefined ||
      spatialReference.state !== 'incomplete' ||
      ref.transform.some(
        (n, i) =>
          !(Math.abs(n - (grid.pixelToWorld[i] ?? NaN)) <= 1e-10 * Math.max(1, Math.abs(n))),
      )
    )
      throw Error('IRIS coordinate or band metadata mismatch')
    const view = ds.createView({
      levelId: primaryLevelId,
      spatialDimensions: ['x', 'y'],
      sourceBands: [0],
      nonSpatial: [],
    })
    const check = async (region: GeoPixelRegion, hash: string) => {
      const count = region.width * region.height
      const bytes = new Uint8Array(count * 5)
      const out = new DataView(bytes.buffer)
      let next = region.y,
        valid = 0
      reads.length = 0
      for await (const tile of view.readPixelRegion({ region })) {
        try {
          if (
            !(tile.data instanceof Float32Array) ||
            tile.x !== region.x ||
            tile.width !== region.width ||
            tile.y !== next
          )
            throw Error('Unexpected IRIS tile shape or sample type')
          for (let j = 0; j < tile.height; j++, next++) {
            for (let i = 0; i < tile.width; i++) {
              const pos = (next - region.y) * tile.width + i
              const value = tile.data[j * tile.rowStrideElements + i] ?? NaN
              out.setFloat32(4 * pos, value, true)
              const flag = Number(value !== bands[0]?.noData)
              bytes[count * 4 + pos] = flag
              valid += flag
            }
          }
        } finally {
          tile.release()
        }
      }
      if (next !== region.y + region.height || (await digest(bytes)) !== hash)
        throw Error('IRIS sample or mask mismatch')
      if (
        reads.length !== region.height ||
        reads.some(
          ({ start, length }, i) =>
            length !== region.width ||
            start !== 640 + (grid.height - region.y - 1 - i) * grid.width + region.x,
        )
      )
        throw Error('Unexpected IRIS source window')
      return valid
    }
    for (const { hash, ...region } of ref.windows) await check(region, hash)
    if (
      (await check({ x: 0, y: 0, width: grid.width, height: grid.height }, ref.valuesAndMask)) !==
      ref.valid
    )
      throw Error('IRIS validity count mismatch')
  } finally {
    await doc.close?.()
  }
}
