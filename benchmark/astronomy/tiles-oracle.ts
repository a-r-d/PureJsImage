// Run with the Astropy and fitsio virtual environment on PATH. Python is only a test oracle.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fitsTileDecoders as tileDecoders } from '../../src/scientific/astronomy/fits-tiles.ts'
import { openFits } from '../../src/scientific/formats/fits.ts'
import { rasterBlockToNumericTile } from '../../src/scientific/numeric-tile.ts'
import {
  encodeFitsCompressed,
  type FitsImageValues,
  type FitsQuantizationOptions,
  type FitsTileCompression,
} from '../../src/scientific/writers/fits.ts'

const width = 47
const height = 13
const count = width * height
const numbers = Array.from(
  { length: count },
  (_, i) => ((i * 512316783) % 2123323523) - (i % 13 === 2 ? 1345000000 : 0),
)
numbers.splice(
  0,
  12,
  0,
  255,
  -128,
  127,
  -32768,
  32767,
  65535,
  -2147483648,
  2147483647,
  4294967295,
  0,
  0,
)
const floats = numbers.map((_, i) => [0, -0, NaN, Math.PI, -45.3, 14, 13, 99][i % 8] ?? 0)
const integers: readonly [string, FitsImageValues][] = [
  ['i1', new Int8Array(numbers)],
  ['u1', new Uint8Array(numbers)],
  ['i2', new Int16Array(numbers)],
  ['u2', new Uint16Array(numbers)],
  ['i4', new Int32Array(numbers)],
  ['u4', new Uint32Array(numbers)],
]
const cases: { name: string; file: string; dtype: string; expected: string; maxError: number }[] =
  []
const base64 = (array: ArrayBufferView) =>
  Buffer.from(array.buffer, array.byteOffset, array.byteLength).toString('base64')

async function check(
  compression: FitsTileCompression,
  dtype: string,
  values: FitsImageValues,
  quantization?: FitsQuantizationOptions,
) {
  const data = await encodeFitsCompressed({
    compression,
    values,
    dimensions: [width, height],
    tile: compression === 'HCOMPRESS_1' ? [20, 7] : [23, 6],
    checksum: true,
    ...(quantization ? { quantization } : {}),
  })
  const image = await (await openFits(data, { tileDecoders })).openImage(1)
  let maxError = 0
  const output = values.slice()
  let samples = 0
  for await (const block of image.readPlane({ t: 0, z: 0 })) {
    const tile = rasterBlockToNumericTile(block)
    try {
      for (let y = 0; y < tile.height; y++)
        for (let x = 0; x < tile.width; x++) {
          const i = (block.y + y) * width + block.x + x
          const v = tile.data[y * tile.rowStrideElements + x]
          const original = values[i]
          if (
            quantization &&
            typeof v === 'number' &&
            typeof original === 'number' &&
            Number.isFinite(original)
          ) {
            assert(Number.isFinite(v))
            maxError = Math.max(maxError, Math.abs(v - original))
            assert(maxError <= quantization.step / 2 + 0.00001)
            if (quantization.mode === 'SUBTRACTIVE_DITHER_2' && original === 0) assert(v === 0)
            output[i] = v
          } else assert(Object.is(v, original))
          samples++
        }
    } finally {
      tile.release()
    }
  }
  assert.equal(samples, count)
  cases.push({
    name: [compression, dtype, quantization?.mode].filter(Boolean).join('/'),
    dtype,
    file: base64(data),
    expected: base64(output),
    maxError,
  })
}

for (const compression of ['GZIP_1', 'GZIP_2', 'RICE_1'] as const) {
  for (const [dtype, values] of integers) await check(compression, dtype, values)
  for (const [dtype, values] of [
    ['f4', new Float32Array(floats)],
    ['f8', new Float64Array(floats)],
  ] as const) {
    if (compression === 'RICE_1') {
      await check(compression, dtype, values, { mode: 'NO_DITHER', step: 0.025 })
      for (const mode of ['SUBTRACTIVE_DITHER_1', 'SUBTRACTIVE_DITHER_2'] as const)
        await check(compression, dtype, values, { mode, step: 0.025, seed: 7821 })
    } else await check(compression, dtype, values)
  }
  if (compression !== 'RICE_1') {
    const wide = numbers.map((_, i) => BigInt(i) * 914810021512399851n)
    await check(compression, 'i8', new BigInt64Array(wide))
    await check(compression, 'u8', new BigUint64Array(wide))
  }
}
for (const [dtype, values] of integers)
  if (['u1', 'i2', 'i4'].includes(dtype)) await check('HCOMPRESS_1', dtype, values)
await check(
  'PLIO_1',
  'i4',
  Int32Array.from(numbers, (_, i) => (i % 22 === 0 ? 0xff_ffff : i % 5 === 0 ? 44 : 0)),
)

// Keep invalid sample conventions separate from comparisons of numeric values.
for (const compression of ['GZIP_1', 'GZIP_2', 'RICE_1'] as const) {
  const special = new Float64Array([0, NaN, -0, 1e300, 1e8, -1e8, Infinity, -Infinity])
  const common = { compression, tile: [2, 2], checksum: true } as const
  const encoded = await encodeFitsCompressed({
    ...common,
    dimensions: [4, 2],
    values: special,
    ...(compression === 'RICE_1'
      ? { quantization: { mode: 'NO_DITHER' as const, step: 0.1 } }
      : {}),
  })
  const scaled = await encodeFitsCompressed({
    ...common,
    dimensions: [3, 2],
    values: new Int16Array([0, -5, 123, -32768, 37, -1]),
    blank: -32768,
    bzero: 444,
    bscale: 1.25,
  })
  for (const [kind, bytes, expected] of [
    ['special', encoded, special],
    ['blank', scaled, new Float64Array([444, 437.75, 597.75, NaN, 490.25, 442.75])],
  ] as const) {
    const image = await (await openFits(bytes, { tileDecoders })).openImage(1)
    const actual = new Float64Array(expected.length)
    for await (const block of image.readPlane({ z: 0, t: 0 })) {
      const tile = rasterBlockToNumericTile(block)
      try {
        for (let y = 0; y < tile.height; y++)
          for (let x = 0; x < tile.width; x++)
            actual[(tile.y + y) * image.sizeX + tile.x + x] = Number(
              tile.data[y * tile.rowStrideElements + x],
            )
      } finally {
        tile.release()
      }
    }
    assert.deepEqual(actual, expected)
    cases.push({
      name: `${compression}/${kind}`,
      file: base64(bytes),
      expected: base64(expected),
      dtype: 'f8',
      maxError: 0,
    })
  }
}

const reference = `
import astropy, fitsio, numpy as np, sys, json, tempfile
from astropy.io import fits
from base64 import b64decode
results = []
for item in json.load(sys.stdin):
    name, dtype = item["name"], item["dtype"]
    rows = 2 if name.endswith(('/special','/blank')) else 13
    expected = np.frombuffer(b64decode(item["expected"]), dtype=dtype).reshape(rows, -1)
    with tempfile.NamedTemporaryFile(suffix=".fits") as file:
        file.write(b64decode(item["file"]))
        file.flush()
        with fits.open(file.name, disable_image_compression=True) as doc:
            for hdu in doc:
                assert hdu.verify_checksum() == 1 and hdu.verify_datasum() == 1, name
        np.testing.assert_array_equal(fits.getdata(file.name, 1), expected, err_msg=name)
        status = "exact"
        try:
            data = fitsio.read(file.name, ext=1)
        except OSError as err:
            if dtype not in ("i8", "u8") or "illegal datatype" not in str(err):
                raise
            status = "unsupported int64 tile datatype"
        else:
            if name.endswith('/blank') and data[1,0] == -40516:
                expected = expected.copy()
                expected[1,0] = -40516
                status = "fitsio returns the scaled BLANK sentinel"
            if name == 'RICE_1/special' and np.all(np.isnan(data[1,2:])):
                expected = expected.copy()
                expected[1,2:] = np.nan
                status = "fitsio maps gzip fallback infinities to NaN"
            np.testing.assert_array_equal(data, expected, err_msg=name)
        results.append(dict(case=name, astropy="exact", cfitsio=status, maxAbsError=item["maxError"]))
print(json.dumps(dict(astropy=astropy.__version__, numpy=np.__version__, fitsio=fitsio.__version__,
                      cfitsio=fitsio.cfitsio_version(), results=results), indent=2))
`
process.stdout.write(execFileSync('python3', ['-c', reference], { input: JSON.stringify(cases) }))
