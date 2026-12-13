import assert from 'node:assert/strict'
import { crc32 } from 'node:zlib'
import sharp from 'sharp'
import { expectedIndexedRgba, indexedPng } from '../../../tests/helpers/indexed-png.ts'
import { localWorker } from '../local.ts'

const mf = await localWorker('checkout/worker.ts')
const post = (path: string, body: Buffer) =>
  mf.dispatchFetch(`http://localhost/${path}`, { method: 'POST', body })

async function rejects(path: string, input: Buffer, code: string) {
  const response = await post(path, input)
  assert.equal(response.status, 422)
  assert.equal(await response.text(), code)
}

async function checkPhoto(icc: boolean) {
  // The dark left half should become the top half after the quarter turn.
  const input = await sharp(Buffer.of(32, 32, 32, 192, 192, 192), {
    raw: { width: 2, height: 1, channels: 3 },
  })
    .resize(8000, 6000, { fit: 'fill', kernel: 'nearest' })
    .withMetadata({ orientation: 6 })
    .withIccProfile('srgb', { attach: icc })
    .jpeg({ quality: 84, progressive: true, chromaSubsampling: '4:2:0' })
    .toBuffer()
  const source = await sharp(input).metadata()
  assert.equal(source.orientation, 6)
  assert.equal(source.hasProfile, icc)
  assert(source.isProgressive)
  if (!icc) await rejects('jpeg/tight', input, 'LIMIT_EXCEEDED')
  const response = await post(icc ? 'jpeg/icc' : 'jpeg', input)
  assert.equal(response.status, 200)
  const jpeg = sharp(Buffer.from(await response.arrayBuffer()))
  const metadata = await jpeg.metadata()
  assert.equal(metadata.orientation, undefined)
  assert.deepEqual(metadata.icc, source.icc)
  const { info, data } = await jpeg.raw().toBuffer({ resolveWithObject: true })
  assert.deepEqual([info.width, info.height, info.channels], [1500, 2000, 3])
  for (let i = 0; i < data.length; i++) {
    const expected = i < data.length / 2 ? 32 : 192
    if (data[i] !== expected) assert.fail(`Wrong JPEG value ${data[i]} at index ${i}`)
  }
  if (icc) {
    console.log('Progressive JPEG with ICC profile preserved, 1500 × 2000')
  } else {
    assert.equal(response.headers.get('X-Scale-Denominator'), '4')
    const bytes = Number(response.headers.get('X-Planned-Bytes'))
    assert(bytes > 16 * 1024 * 1024 && bytes <= 64 * 1024 * 1024)
    console.log('Progressive JPEG at 1/4 scale, 1500 × 2000, planned bytes', bytes)
  }
}

try {
  await checkPhoto(false)
  await checkPhoto(true)
  for (const adam7 of [false, true]) {
    const input = indexedPng(8, adam7, true, 'extra-row')
    const response = await post('png', input)
    assert.equal(response.status, 200)
    assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], expectedIndexedRgba(true))
    await rejects('png/default', input, 'INVALID_INPUT')
    await rejects('png/strict', input, 'INVALID_INPUT')
    await rejects('png/tight', input, 'LIMIT_EXCEEDED')
    await rejects('png', indexedPng(8, adam7, true, 'missing'), 'INVALID_INPUT')
    // Break the zlib checksum but keep the outer PNG chunk valid.
    const start = input.indexOf('IDAT')
    const end = start + 4 + input.readUInt32BE(start - 4)
    input[end - 1] = input.readUInt8(end - 1) ^ 1
    input.writeUInt32BE(crc32(input.subarray(start, end)), end)
    await rejects('png', input, 'INVALID_INPUT')
    console.log('PNG palette and four extra inflated bytes, Adam7', adam7)
  }
} finally {
  await mf.dispose()
}
