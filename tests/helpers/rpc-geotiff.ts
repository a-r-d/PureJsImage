import { geoTiffReader } from '../../src/geo/readers/geotiff.ts'
import type { ScientificDataset } from '../../src/scientific/dataset.ts'
import { BlobSource } from '../../src/source.ts'
import { digest } from './tiled-oracle.ts'

// Four 256-row strips with a distinct ramp in each row. The space before
// strip zero keeps all raster data outside the TIFF header read-ahead.
export const stripBytes = 65_536
export const rpcOffset = 512
export const rpcEntry = 10 + 11 * 12
export const controlRpc = [
  -1,
  -1,
  512,
  128,
  40,
  -70,
  10,
  512,
  128,
  0.125,
  0.125,
  250,
  ...Array.from({ length: 80 }, (_, i) => (i === 20 || i === 60 ? 1 : (i - 32) / 131_072)),
]

export function rpcTiff(little: boolean, affine = false) {
  const data = new Uint8Array(5 * stripBytes)
  const v = new DataView(data.buffer)
  v.setUint16(0, little ? 0x4949 : 0x4d4d)
  v.setUint16(2, 42, little)
  v.setUint32(4, 8, little)
  v.setUint16(8, affine ? 14 : 12, little)
  let offset = 10
  function tag(id: number, type: number, count: number, value: number) {
    v.setUint16(offset, id, little)
    v.setUint16(offset + 2, type, little)
    v.setUint32(offset + 4, count, little)
    if (type === 3) v.setUint16(offset + 8, value, little)
    else v.setUint32(offset + 8, value, little)
    offset += 12
  }
  tag(256, 3, 1, 256)
  tag(257, 3, 1, 1024)
  tag(258, 3, 1, 8)
  tag(259, 3, 1, 1)
  tag(262, 3, 1, 1)
  tag(273, 4, 4, 192)
  tag(277, 3, 1, 1)
  tag(278, 3, 1, 256)
  tag(279, 4, 4, 208)
  tag(284, 3, 1, 1)
  tag(339, 3, 1, 1)
  if (affine) {
    tag(33550, 12, 3, 224)
    tag(33922, 12, 6, 248)
    for (const [i, n] of [2, 3, 0, 0, 0, 0, 100, 200, 0].entries())
      v.setFloat64(224 + 8 * i, n, little)
  }
  tag(50844, 12, 92, rpcOffset)
  for (const [i, n] of controlRpc.entries()) v.setFloat64(rpcOffset + 8 * i, n, little)
  for (let i = 0; i < 4; i++) {
    v.setUint32(192 + 4 * i, (i + 1) * stripBytes, little)
    v.setUint32(208 + 4 * i, stripBytes, little)
  }
  for (let y = 0; y < 1024; y++)
    for (let x = 0; x < 256; x++) data[stripBytes + 256 * y + x] = (y * 3 + x) % 251
  return data
}

export async function readRpcWindow(
  ds: ScientificDataset,
  x: number,
  y: number,
  width: number,
  height: number,
) {
  const out = new Uint8Array(width * height)
  let rows = 0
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
        block.y !== y + rows ||
        block.width !== width ||
        block.format.sampleType !== 'uint8' ||
        block.format.channels !== 1
      )
        throw Error('Unexpected TIFF plane layout')
      for (let r = 0; r < block.height; r++) {
        const start = r * block.stride
        out.set(block.data.subarray(start, start + width), rows++ * width)
      }
    } finally {
      block.release?.()
    }
  }
  if (rows !== height) throw Error('Incomplete TIFF plane')
  return out
}

// TIFF tag 50844 from tifffile as big-endian binary64. GDAL and tifffile
// independently verified the full image, the edge crop and the all-valid mask.
export const rpcInput = '2a5fe896e413a895b98b863c7bc24919fd7afeef732003e7ed922bb79012962a'
export async function checkRpcFile(blob: Blob) {
  if ((await digest(new Uint8Array(await blob.arrayBuffer()))) !== rpcInput)
    throw Error('RPC fixture changed')
  const doc = await geoTiffReader.open({ primary: { id: 'rpc', source: new BlobSource(blob) } })
  try {
    const profile = (await doc.inspectStructure()).geospatialMetadata[0]
    if (doc.datasets.length || profile?.affine || profile?.bounds || profile?.rpcTag?.length !== 92)
      throw Error('Expected a pixel array and RPC metadata only')
    const tag = new Uint8Array(736)
    const view = new DataView(tag.buffer)
    for (const [i, n] of profile.rpcTag.entries()) view.setFloat64(i * 8, n)
    if ((await digest(tag)) !== '3385657a66b9e9db5ff870db635d166c44d27921f222c201bd82d48501ed4d22')
      throw Error('RPC doubles changed')
    const ds = await doc.pixelSpace?.openDataset('series-0')
    if (!ds || ds.descriptor.spatialReference || ds.descriptor.noDataValue !== undefined)
      throw Error('Expected unregistered pixels with no missing samples')
    const edge = await readRpcWindow(ds, 17, 18, 3, 2)
    const plane = await readRpcWindow(ds, 0, 0, 20, 20)
    if (
      edge.join() !== '123,107,123,115,99,107' ||
      (await digest(plane)) !== 'b55a841b7b95be907f6bb0d358b8d10c9dce6e485381eb9accb71e653597d9a1'
    )
      throw Error('RPC pixel mismatch')
  } finally {
    await doc.close?.()
  }
}
