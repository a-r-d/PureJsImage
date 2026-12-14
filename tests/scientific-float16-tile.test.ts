import { expect, it } from 'vitest'
import { rasterBlockToNumericTile } from '../src/scientific/index.ts'

// Independent binary16 reference. Non-finite encodings use the same canonical NaN
// as the original arithmetic conversion, regardless of the input sign and payload.
const expectedSample = (bits: number): number => {
  const sign = bits < 0x8000 ? 1 : -1
  const exponent = (bits >>> 10) & 31
  const mantissa = bits & 1023
  if (exponent === 31) return mantissa === 0 ? sign * Infinity : Number.NaN
  if (exponent === 0) return sign * mantissa * 2 ** -24
  return sign * (1024 + mantissa) * 2 ** (exponent - 25)
}

it.each(['float32', 'float64'] as const)(
  'expands all binary16 encodings to the exact %s bytes in padded rows',
  (targetSampleType) => {
    const width = 256
    const stride = width * 2 + 2
    const data = new Uint8Array(1 + stride * 256).subarray(1)
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
    const Storage = targetSampleType === 'float32' ? Float32Array : Float64Array
    const destination = new Storage(256 * (width + 1)).fill(42)
    const expected = destination.slice()
    for (let bits = 0; bits < 65_536; bits++) {
      const offset = bits + (bits >>> 8)
      view.setUint16(offset * 2, bits, false)
      expected[offset] = expectedSample(bits)
    }
    const tile = rasterBlockToNumericTile(
      {
        x: 7,
        y: 5,
        width,
        height: 256,
        stride,
        format: { sampleType: 'float16', channels: 1, planar: false },
        data,
      },
      { targetSampleType, destination },
    )
    try {
      expect(tile.data).toBe(destination)
      expect(tile.rowStrideElements).toBe(width + 1)
      const actual = new Uint8Array(destination.buffer)
      expect(new Uint8Array(expected.buffer).findIndex((byte, i) => byte !== actual[i])).toBe(-1)
    } finally {
      tile.release()
    }
  },
)

it.each([true, false])('honors half sample strides with two channels and planar=%s', (planar) => {
  const data = new Uint8Array(21)
  const view = new DataView(data.buffer)
  const offsets = planar ? [0, 2, 5, 7, 12, 14, 17, 19] : [0, 2, 4, 6, 9, 11, 13, 15]
  for (const [index, offset] of offsets.entries()) view.setUint16(offset, 0x3c00 + index, false)
  const tile = rasterBlockToNumericTile({
    x: 1,
    y: 1,
    width: 2,
    height: 2,
    stride: planar ? 5 : 9,
    ...(planar ? { planeStride: 12 } : {}),
    format: { sampleType: 'float16', channels: 2, planar },
    data,
  })
  try {
    const samples = offsets.map((_, index) => 1 + index / 1024)
    if (planar) samples.splice(4, 0, 0, 0)
    expect(tile.data).toEqual(Float32Array.from(samples))
  } finally {
    tile.release()
  }
})
