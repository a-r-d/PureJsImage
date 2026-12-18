import { createGeoTiffReader } from '../../src/geo/readers/geotiff.ts'
import { openJpegXlSequence } from '../../src/jpegxl.ts'
import type { ImageSource } from '../../src/source.ts'

export const compressedMaps = [
  'jpeg2000',
  'jpegxl',
  'lerc_zstd',
  'zstd',
  'jpeg2000-8',
  'jpegxl-8',
  'jpeg2000-be',
  'jpegxl-be',
]
export const corner = { x: 30, y: 14, width: 5, height: 7 }

export async function checkCompressedMap(source: ImageSource, byte: boolean, region = corner) {
  const doc = await createGeoTiffReader({ limits: { openJpegXlSequence } }).open({
    primary: { id: 'map', source },
  })
  try {
    const dataset = await doc.openDataset('series-0')
    const { grid, spatialDimensions, sampleType, axes } = dataset.descriptor
    if (
      grid.pixelToWorld.join() !== '2,0,100,0,-3,200' ||
      sampleType !== (byte ? 'uint8' : 'uint16')
    )
      throw Error('Grid or sample type mismatch')
    const view = dataset.createView({
      spatialDimensions: [spatialDimensions.x.id, spatialDimensions.y.id],
      nonSpatial: axes.map((a) => ({ kind: 'index' as const, axisId: a.id, index: 0 })),
      sourceBands: [0],
      levelId: '0',
    })
    const seen = new Uint8Array(region.width * region.height)
    for await (const t of view.readPixelRegion({ region })) {
      try {
        if (
          t.x < region.x ||
          t.y < region.y ||
          t.x + t.width > region.x + region.width ||
          t.y + t.height > region.y + region.height ||
          t.sampleType !== sampleType
        )
          throw Error('Bad tile')
        for (let j = 0; j < t.height; j++)
          for (let i = 0; i < t.width; i++) {
            const x = t.x + i,
              y = t.y + j,
              index = (y - region.y) * region.width + x - region.x
            const v = 17 + 257 * x + 1297 * y + x * y
            if (seen[index] || t.data[j * t.rowStrideElements + i] !== (byte ? v & 255 : v))
              throw Error(`Wrong native sample at ${x},${y}`)
            seen[index] = 1
          }
      } finally {
        t.release()
      }
    }
    if (seen.includes(0)) throw Error('Incomplete window')
    return seen.length
  } finally {
    await doc.close?.()
  }
}
