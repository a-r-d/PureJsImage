// Run with node scripts/generate-color-fixtures.ts. The tests only read these files.
import { mkdir, writeFile } from 'node:fs/promises'
import { crc32, deflateSync } from 'node:zlib'
import sharp from 'sharp'
import { encodeJpegXlNative } from '../src/jpegxl.ts'
import { grayGammaProfile } from '../tests/icc-fixtures.ts'

const dir = new URL('../tests/fixtures/color/', import.meta.url)
await mkdir(dir, { recursive: true })
const save = (name: string, data: Uint8Array) => writeFile(new URL(name, dir), data)
const u32 = (n: number) => {
  const bytes = Buffer.alloc(4)
  bytes.writeUInt32BE(n)
  return bytes
}
const chunk = (type: string, data: Uint8Array) => {
  const body = Buffer.concat([Buffer.from(type), data])
  return Buffer.concat([u32(data.length), body, u32(crc32(body))])
}
const png = (width: number, height: number, depth: number, type: number, ...chunks: Buffer[]) =>
  Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([u32(width), u32(height), Buffer.of(depth, type, 0, 0, 0)])),
    ...chunks,
    chunk('IEND', Buffer.alloc(0)),
  ])

// The same seven native gray values with a linear ICC curve in two containers.
const samples = Uint16Array.of(0, 28672, 30720, 32768, 34816, 36864, 65535)
const profile = grayGammaProfile('XYZ ', 1)
const gray = Buffer.alloc(1 + samples.byteLength)
for (const [i, v] of samples.entries()) gray.writeUInt16BE(v, 1 + 2 * i)
await save(
  'gray.png',
  png(
    samples.length,
    1,
    16,
    0,
    chunk('iCCP', Buffer.concat([Buffer.from('Gray\0\0'), deflateSync(profile)])),
    chunk('IDAT', deflateSync(gray)),
  ),
)
await save(
  'gray.jxl',
  await encodeJpegXlNative({
    width: samples.length,
    height: 1,
    color: [{ data: samples, bitDepth: 16 }],
    iccProfile: profile,
  }),
)

// Pack 0..3 in two bits each, and 4,8 in four bits each. The one-bit image
// puts its white sample at the midpoint of a two-unit window.
for (const [depth, packed] of [
  [1, 0x55],
  [2, 0x1b],
  [4, 0x48],
] as const) {
  await save(
    `gray${depth}.png`,
    png(8 / depth, 1, depth, 0, chunk('IDAT', deflateSync(Buffer.of(0, packed)))),
  )
}

// Match gray2.png exactly, including its original 0..3 sample range.
await save('gray2.pgm', Buffer.from('P2\n4 1\n3\n0 1 2 3\n'))
await save(
  'gray2.tif',
  await sharp(Buffer.of(0, 85, 170, 255), { raw: { width: 4, height: 1, channels: 1 } })
    .toColourspace('b-w')
    .tiff({ bitdepth: 2, compression: 'none' })
    .toBuffer(),
)
await save(
  'gray2.jxl',
  await encodeJpegXlNative({
    width: 4,
    height: 1,
    color: [{ data: Uint8Array.of(0, 1, 2, 3), bitDepth: 2 }],
  }),
)

// Opposite rows make a wrong rotation or crop visible. Include the toe of the sRGB curve.
const linear = chunk('cICP', Buffer.of(1, 8, 0, 1))
const exif = chunk(
  'eXIf',
  Buffer.from('4d4d002a00000008000101120003000000010006000000000000', 'hex'),
)
const colors = [
  [0, 1, 64],
  [32, 128, 255],
  [180, 100, 40],
  [255, 0, 128],
]
for (const depth of [8, 16]) {
  const row = (pixels: number[][]) => [
    0,
    ...pixels.flatMap((rgb) => (depth === 8 ? rgb : rgb.flatMap((x) => [x, x]))),
  ]
  const rows = Buffer.from([...row(colors), ...row(colors.toReversed())])
  const data = chunk('IDAT', deflateSync(rows))
  await save(`linear${depth}.png`, png(4, 2, depth, 2, linear, exif, data))
  if (depth === 16) {
    // A power of two is distinct from both linear light and the sRGB curve.
    await save('gamma16.png', png(4, 2, depth, 2, chunk('gAMA', u32(50_000)), data))
    await save('p3-16.png', png(4, 2, depth, 2, chunk('cICP', Buffer.of(12, 13, 0, 1)), data))
  }
}
await save(
  'overlay.webp',
  await sharp(Buffer.of(128, 64, 0, 255, 255, 128, 0, 128), {
    raw: { width: 2, height: 1, channels: 4 },
  })
    .webp({ lossless: true })
    .toBuffer(),
)

// Frame one blends over the left pixel, then restores it. Frame two changes only the right.
const frame = (seq: number, width: number, x: number, dispose: number) =>
  chunk(
    'fcTL',
    Buffer.concat([
      u32(seq),
      u32(width),
      u32(1),
      u32(x),
      u32(0),
      Buffer.of(0, 1, 0, 10, dispose, 1),
    ]),
  )
await save(
  'over.png',
  png(
    2,
    1,
    8,
    6,
    linear,
    chunk('acTL', Buffer.concat([u32(3), u32(0)])),
    frame(0, 2, 0, 0),
    chunk('IDAT', deflateSync(Buffer.of(0, 32, 32, 32, 255, 64, 64, 64, 255))),
    frame(1, 1, 0, 2),
    chunk('fdAT', Buffer.concat([u32(2), deflateSync(Buffer.of(0, 224, 224, 224, 128))])),
    frame(3, 1, 1, 0),
    chunk('fdAT', Buffer.concat([u32(4), deflateSync(Buffer.of(0, 192, 192, 192, 128))])),
  ),
)
