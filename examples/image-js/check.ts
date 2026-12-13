import assert from 'node:assert/strict'
import { openAsBlob } from 'node:fs'
import { decode, type Image } from 'image-js'
import { BlobSource } from 'purejsimage/browser'
import { openTiffDocument } from 'purejsimage/tiff'
import { inkRegions, readPage } from './scan.ts'

function measurements(image: Image) {
  return inkRegions(image)
    .map(({ origin, surface }) => [origin.column, origin.row, surface] as const)
    .sort((a, b) => a[2] - b[2])
}

for (const [name, compression] of Object.entries({ ccittfax4: 4, packbits: 32773, lzw: 5 })) {
  const file = await openAsBlob(`scans/${name}.tif`)
  const doc = await openTiffDocument(new BlobSource(file))
  assert.deepEqual(
    doc.topLevelDirectories.map((d) => d.compression),
    [compression, compression],
  )

  // Check the guide's comparison against the locked image-js decoder.
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (compression === 4) assert.throws(() => decode(bytes), /Unsupported Compression: 4/)
  if (compression === 32773) assert.throws(() => decode(bytes), /Unsupported Compression: PackBits/)

  for (const page of [1, 2]) {
    const image = await readPage(file, page)
    const { width, height, channels, bitDepth, data } = image.getRawImage()
    assert.deepEqual([width, height, channels, bitDepth], [64, 48, 1, 8])
    const expected = new Uint8Array(width * height)
    const clockwise = new Uint8Array(width * height)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const small = x >= 4 && x < 10 && y >= 5 && y < 11
        const large = page === 2 && x >= 32 && x < 42 && y >= 22 && y < 32
        const value = small || large ? 0 : 255
        expected[y * width + x] = value
        clockwise[x * height + height - 1 - y] = value
      }
    }
    if (compression === 5 && page === 1) {
      assert.deepEqual(decode(bytes).getRawImage().data, expected)
    }
    assert.deepEqual(data, expected, `${name} page ${page} pixels`)
    assert.deepEqual(
      measurements(image),
      [
        [4, 5, 36],
        [32, 22, 100],
      ].slice(0, page),
    )

    const rotated = image.rotate(90)
    assert.deepEqual(rotated.getRawImage().data, clockwise, `${name} page ${page} rotated pixels`)
    assert.deepEqual([rotated.width, rotated.height], [48, 64])
    assert.deepEqual(
      measurements(rotated),
      [
        [37, 4, 36],
        [16, 32, 100],
      ].slice(0, page),
    )
  }
  console.log(`${name} passed both pages, every pixel, ink regions and rotation`)
}

const scan = await openAsBlob('scans/ccittfax4.tif')
await assert.rejects(readPage(scan, 0), RangeError)
await assert.rejects(readPage(scan, 1.5), RangeError)
await assert.rejects(readPage(scan, 3), { code: 'INVALID_INPUT' })
await assert.rejects(readPage(await openAsBlob('scans/rgb.tif'), 1), /Expected packed gray8/)
const oversized = new Blob([scan, new Uint8Array(1_000_001 - scan.size)])
await assert.rejects(readPage(oversized, 1), { code: 'LIMIT_EXCEEDED' })
