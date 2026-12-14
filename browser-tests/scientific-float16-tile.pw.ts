import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

type Consumer = Pick<
  typeof import('purejsimage/scientific'),
  'rasterBlockToNumericTile' | 'measureScientificPlane' | 'normalizeScientificDatasetDescriptor'
>

test('half samples have identical float32 bytes with and without native support', async ({
  page,
}) => {
  const bundle = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `export {
        rasterBlockToNumericTile, measureScientificPlane, normalizeScientificDatasetDescriptor
      } from 'purejsimage/scientific'`,
    },
    tsconfigRaw: {},
    platform: 'browser',
    format: 'esm',
    bundle: true,
    write: false,
  })
  const body = bundle.outputFiles[0]?.text
  if (!body) throw new Error('Missing scientific consumer bundle')
  await page.route('/tiles.js', (route) => route.fulfill({ contentType: 'text/javascript', body }))
  await page.route('/tiles.html', (route) => route.fulfill({ contentType: 'text/html', body: '' }))
  await page.goto('/tiles.html')
  const result = await page.evaluate(async (url) => {
    const {
      rasterBlockToNumericTile,
      measureScientificPlane,
      normalizeScientificDatasetDescriptor,
    }: Consumer = await import(url)
    const data = new Uint8Array(2 * 65_536)
    const view = new DataView(data.buffer)
    for (let bits = 0; bits < 65_536; bits++) view.setUint16(2 * bits, bits, false)
    const block = {
      x: 0,
      y: 0,
      width: 256,
      height: 256,
      stride: 512,
      format: { sampleType: 'float16' as const, channels: 1, planar: false },
      data,
    }
    const convert = () => {
      const tile = rasterBlockToNumericTile(block)
      try {
        if (!(tile.data instanceof Float32Array)) throw new Error('Unexpected half storage')
        return tile.data.slice()
      } finally {
        tile.release()
      }
    }
    let reads = 0
    const measurement = await measureScientificPlane(
      {
        descriptor: normalizeScientificDatasetDescriptor({
          schemaVersion: 1,
          axes: [
            { id: 'x', kind: 'space', length: 256, coordinates: { type: 'index' } },
            { id: 'y', kind: 'space', length: 256, coordinates: { type: 'index' } },
          ],
          sampleType: 'float16',
          components: [{ id: 'flux', kind: 'scalar' }],
          capabilities: {
            regionReads: true,
            resolutionLevels: false,
            planeReads: { kind: 'any-axis-pair' },
          },
        }),
        async *readPlane() {
          reads++
          yield block
        },
      },
      {
        plane: { displayAxes: ['x', 'y'], fixedIndices: [] },
        range: { mode: 'dataset' },
        statistics: { mean: true, invalidSamples: true },
      },
    )
    const native = convert()
    Object.defineProperty(DataView.prototype, 'getFloat16', { value: undefined })
    const fallback = convert()
    const bytes = new Uint8Array(native.buffer)
    return {
      reads,
      range: measurement.range,
      invalidSamples: measurement.invalidSamples,
      mismatch: new Uint8Array(fallback.buffer).findIndex((byte, i) => byte !== bytes[i]),
      minSubnormal: native[1],
      maxFinite: native[0x7bff],
      negativeZero: Object.is(native[0x8000], -0),
      nan: Number.isNaN(native[0xfc01]),
    }
  }, '/tiles.js')
  expect(result).toEqual({
    reads: 1,
    range: { min: -65_504, max: 65_504 },
    invalidSamples: 2048,
    mismatch: -1,
    minSubnormal: 2 ** -24,
    maxFinite: 65_504,
    negativeZero: true,
    nan: true,
  })
})
