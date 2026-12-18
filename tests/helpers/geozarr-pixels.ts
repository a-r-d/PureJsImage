import { createGeoZarrReader } from '../../src/geo/readers/geozarr/index.ts'
import type { ScientificDataset } from '../../src/scientific/dataset.ts'
import { BlobSource } from '../../src/source.ts'
import { digest } from './tiled-oracle.ts'
import { zarrV3ArrayMetadata } from './zarr-metadata-fixtures.ts'

export const pixelAttributes = {
  _ARRAY_DIMENSIONS: ['y', 'x'],
  crs: 'EPSG:4326',
  transform: [10, 0.5, 0, 20, 0, -0.5],
}

export async function readPixelWindow(
  ds: ScientificDataset,
  x: number,
  y: number,
  width: number,
  height: number,
) {
  const values: number[] = []
  for await (const block of ds.readPlane({
    displayAxes: ['x', 'y'],
    fixedIndices: [],
    x,
    y,
    width,
    height,
  })) {
    try {
      if (
        block.x !== x ||
        block.y !== y + values.length / width ||
        block.width !== width ||
        block.format.sampleType !== 'int16' ||
        block.format.channels !== 1
      )
        throw Error('Unexpected Zarr block')
      const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
      for (let row = 0; row < block.height; row++)
        for (let col = 0; col < width; col++)
          values.push(view.getInt16(row * block.stride + 2 * col))
    } finally {
      block.release?.()
    }
  }
  if (values.length !== width * height) throw Error('Incomplete Zarr window')
  return values
}

// Recreate both objects of the CC0 generated corpus fixture. Verify byte
// identity before comparing with Zarr 3.4.2 and GDAL 3.12.2.
export async function checkZarrPixels() {
  const compact = zarrV3ArrayMetadata({
    shape: [2, 3],
    chunkShape: [2, 3],
    dataType: 'int16',
    attributes: pixelAttributes,
  })
  const metadata: unknown = JSON.parse(new TextDecoder().decode(compact))
  const json = new TextEncoder().encode(`${JSON.stringify(metadata, null, 2)}\n`)
  const chunk = Uint8Array.of(7, 0, 1, 0, 255, 255, 255, 127, 0, 128, 42, 0)
  if (
    (await digest(json)) !== '02557da131229eb4352499e3009aa638e2b755b9fdc876610c903b6d780e5b96' ||
    (await digest(chunk)) !== '738258185a2925f42582e4f66099e86a4e38d791b2d06cc606368054cc054d9d'
  )
    throw Error('Zarr fixture bytes changed')
  const primary = { id: 'metadata', name: 'zarr.json', source: new BlobSource(new Blob([json])) }
  const reader = createGeoZarrReader({ pixelSpaceOnly: true, limits: { rowsPerBlock: 1 } })
  const doc = await reader.open({
    primary,
    companions: {
      async resolve(request) {
        if (request.kind !== 'relative-name' || request.name !== 'c/0/0')
          throw Error('Unexpected chunk request')
        return { id: request.name, source: new BlobSource(new Blob([chunk])) }
      },
    },
  })
  try {
    const ds = await doc.pixelSpace?.openDataset('pixels')
    if (!ds || doc.datasets.length || ds.descriptor.spatialReference)
      throw Error('Expected only a pixel array')
    const values = await readPixelWindow(ds, 0, 0, 3, 2)
    return {
      values,
      marker: ds.descriptor.noDataValue,
      valid: values.map((v) => v !== ds.descriptor.noDataValue),
      column: await readPixelWindow(ds, 2, 0, 1, 2),
      edge: await readPixelWindow(ds, 1, 1, 2, 1),
      raw: doc.metadata.unverifiedGeoreferencing,
    }
  } finally {
    await doc.close?.()
  }
}
