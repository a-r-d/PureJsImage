import assert from 'node:assert/strict'
import { crc32, deflateSync } from 'node:zlib'
import sharp from 'sharp'
import { localWorker } from '../local.ts'

// A 3 × 2 checkerboard. Only palette entry zero exists. Every other pixel
// refers to entry 255. Each scanline starts with filter byte zero.
const color = [44, 88, 187, 127]
const black = [0, 0, 0, 255]
const expected = [color, black, color, black, color, black].flat()

function chunk(name: string, data: Uint8Array) {
  const bytes = Buffer.alloc(data.length + 12)
  bytes.writeUInt32BE(data.length)
  bytes.write(name, 4)
  bytes.set(data, 8)
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4)
  return bytes
}

function indexedPng(adam7: boolean, missingPalette = false) {
  const header = Buffer.from([0, 0, 0, 3, 0, 0, 0, 2, 8, 3, 0, 0, Number(adam7)])
  // Adam7 visits x = 0, 2, 1 in separate passes on the first row.
  const first = adam7 ? [0, 0, 0, 0, 0, 255] : [0, 0, 255, 0]
  const rows = [...first, 0, 255, 0, 255]
  if (!missingPalette) rows.push(0, 0, 0, 0)
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    missingPalette ? Buffer.alloc(0) : chunk('PLTE', Buffer.from(color.slice(0, 3))),
    chunk('tRNS', Buffer.from(color.slice(3))),
    chunk('IDAT', deflateSync(Buffer.from(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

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
    const input = indexedPng(adam7)
    const response = await post('png', input)
    assert.equal(response.status, 200)
    assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], expected)
    await rejects('png/default', input, 'INVALID_INPUT')
    await rejects('png/strict', input, 'INVALID_INPUT')
    await rejects('png/tight', input, 'LIMIT_EXCEEDED')
    await rejects('png', indexedPng(adam7, true), 'INVALID_INPUT')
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
