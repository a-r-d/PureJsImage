import { geoTiffReader } from '../../src/geo/readers/geotiff.ts'
import { BlobSource, type ImageSource } from '../../src/source.ts'
import { digest } from './tiled-oracle.ts'

// Rasterio 1.5.2 / GDAL 3.12.2. Each digest covers little-endian components
// in selection order, then the one-byte validity mask for the original band.
// See docs/geo-architecture.md for the generation recipe.
export const complexFiles = [
  {
    name: 'cint16.tif',
    type: 'int16',
    input: 'b4b60961818d2386f19d43c15dcc7fc0a46c6eac83a3c02478e120213fb2916b',
    hashes: [
      '7f2a44a41fd768f46b929c616ca6ba68e45dc3eadbf931e5c4568ff53a894014',
      '769595ee1f7dc0c5f95cf285db54b2b4542830ba71308d737847e83403e85185',
      '6e9bdf46b81c698005da674c416593aab387039655c2364173951f94583546e7',
      'af15c6fa46a53f2ee892b121876b7fad05fcc15faad6f1a3e024bd532447b597',
    ],
  },
  {
    name: 'cfloat32.tif',
    type: 'float32',
    input: 'bfbada089a6911efca50bcd10fc6913959094fb07cdaedc08f9084d8f86ae1a1',
    hashes: [
      'c1bea09d4a49ad148ee01b387d3d47272a5d4c29cf0d98a69676d284e015bd3f',
      '691e68e8e90d3363b848217f0a1edc1c43b251d32fb41e64a993118aa84d8d03',
      'bd8febdc75f2f98aafab49fd2d61c4a6236166aea8cc73064b2c339e5f0bbade',
      'ed8fa710bf020c84fb60201f453cf9631e8d00a0633ee374747a1270cfdbc94e',
    ],
  },
] as const
export const complexControls = [
  {
    type: 'int16',
    hashes: [
      'dcd000de4d2983dfd3e1d98d0d16af586325099dd5266150f026516bdf060012',
      '4e903be73ff3502a9889bdd359026c57778556d38906a624703f954bc1f58605',
      'cdcfcfdebde2cbff004cf8eed549fa10dbbc1fb83b2427a065e59a5b3c315906',
      '5ae7e6a42304dc6e4176210b83c43024f99a0bce9a870c3b6d2c95fc8ebfb74c',
    ],
  },
  {
    type: 'float32',
    hashes: [
      'f883bd18c1996621301c1ae91ed66ed594a25e9b3fd04b9d3e4b831129565085',
      'c8757bba2287e9e2a06d4be08dd56d1999b6a158a619543f749eef3864902174',
      '93027f1a44050800ba416860f7706c11801e3226f1ef6199b0b948a1bb597fde',
      'd457a489ab837c1f3067bc97fb3fc4a5977553a4dcf3664a702f6e0757207bbb',
    ],
  },
] as const

export async function checkComplexGrid(
  source: ImageSource,
  ref: (typeof complexFiles)[number] | (typeof complexControls)[number],
  little = true,
) {
  const width = 'name' in ref ? 20 : 5,
    height = 'name' in ref ? 20 : 3
  const doc = await geoTiffReader.open({ primary: { id: 'complex', name: 'grid.tif', source } })
  try {
    const ds = await doc.openDataset('series-0')
    const { grid, bands, spatialReference, sampleType, levels, primaryLevelId } = ds.descriptor
    const storage = levels[0]?.storage
    if (
      grid.width !== width ||
      grid.height !== height ||
      grid.pixelRegistration !== 'pixel-is-area' ||
      [60, 0, 440720, 0, -60, 3751320].some((v, i) => v !== grid.pixelToWorld[i]) ||
      spatialReference.authority !== 'EPSG' ||
      spatialReference.code !== 26711 ||
      spatialReference.horizontalUnit?.symbol !== 'm' ||
      grid.noData.kind !== 'none' ||
      bands.some((b) => b.noData !== undefined) ||
      bands.length !== 2 ||
      bands[0]?.name !== 'Real' ||
      bands[1]?.name !== 'Imaginary' ||
      bands.some(
        (b, i) =>
          b.sourceComponentIndex !== i ||
          b.dataType !== ref.type ||
          b.colorInterpretation !== 'undefined',
      ) ||
      storage?.byteOrder !== (little ? 'little-endian' : 'big-endian') ||
      sampleType !== ref.type
    )
      throw Error('Unexpected complex GeoTIFF metadata')
    const requests = [
      { x: 0, y: 0, width, height, sourceBands: [0, 1] },
      { x: width - 3, y: height - 2, width: 3, height: 2, sourceBands: [1, 0] },
      { x: 1, y: 0, width: 2, height: 3, sourceBands: [1] },
      { x: 0, y: 1, width: 1, height: 1, sourceBands: [0] },
    ]
    for (const [i, { sourceBands, ...region }] of requests.entries()) {
      const view = ds.createView({
        spatialDimensions: ['x', 'y'],
        nonSpatial: [],
        sourceBands,
        levelId: primaryLevelId,
      })
      const integer = ref.type === 'int16'
      const n = region.width * region.height,
        size = n * sourceBands.length * (integer ? 2 : 4)
      const bytes = new Uint8Array(size + n)
      // There is no nodata or mask in the supported profile.
      bytes.fill(255, size)
      const out = new DataView(bytes.buffer)
      let pos = 0,
        next = region.y
      for await (const t of view.readPixelRegion({ region })) {
        try {
          if (
            !(integer ? t.data instanceof Int16Array : t.data instanceof Float32Array) ||
            t.componentCount !== sourceBands.length ||
            t.layout !== 'interleaved' ||
            t.x !== region.x ||
            t.width !== region.width ||
            t.y !== next ||
            t.height < 1
          )
            throw Error('Unexpected complex sample layout')
          for (let j = 0; j < t.height; j++)
            for (let k = 0; k < t.width * t.componentCount; k++) {
              const value = t.data[j * t.rowStrideElements + k]
              if (typeof value !== 'number') throw Error('Missing sample')
              if (integer) out.setInt16(pos, value, true)
              else out.setFloat32(pos, value, true)
              pos += integer ? 2 : 4
            }
          next += t.height
        } finally {
          t.release()
        }
      }
      if (pos !== size || (await digest(bytes)) !== ref.hashes[i])
        throw Error(`Complex ${ref.type} mismatch at window ${i}`)
    }
  } finally {
    await doc.close?.()
  }
}
export async function checkComplexFile(ref: (typeof complexFiles)[number], file: Blob) {
  if ((await digest(new Uint8Array(await file.arrayBuffer()))) !== ref.input)
    throw Error('Complex GeoTIFF input hash mismatch')
  await checkComplexGrid(new BlobSource(file), ref)
}
