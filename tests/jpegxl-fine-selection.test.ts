import { Buffer } from 'node:buffer'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { exhaustiveJpegXl, fineResult } from './helpers/jpegxl-parity.ts'

it(
  'exercises fine JPEG XL channel and spatial quantization across a partial group',
  async () => {
    const bundle = await build({
      entryPoints: [fileURLToPath(new URL('./helpers/jpegxl-cone-selection.ts', import.meta.url))],
      bundle: true,
      platform: 'node',
      target: 'node22',
      format: 'esm',
      minify: true,
      write: false,
    })
    const output = bundle.outputFiles[0]
    if (!output) throw new Error('JPEG XL fine fixture bundle is missing')
    const namespace: unknown = await import(
      `data:text/javascript;base64,${Buffer.from(output.text).toString('base64')}`
    )
    if (
      namespace === null ||
      typeof namespace !== 'object' ||
      !('verifyFinePhoto' in namespace) ||
      typeof namespace.verifyFinePhoto !== 'function'
    )
      throw new Error('JPEG XL fine fixture export is missing')
    const result: unknown = await namespace.verifyFinePhoto(exhaustiveJpegXl)
    expect(result).toMatchObject(fineResult)
    if (
      result === null ||
      typeof result !== 'object' ||
      !('quantizers' in result) ||
      !Array.isArray(result.quantizers) ||
      !('ownedPeak' in result)
    )
      throw new Error('JPEG XL fine fixture result is incomplete')
    expect(result.quantizers.length).toBeGreaterThan(1)
    expect(result.ownedPeak).toBeLessThanOrEqual(67_108_864)
  },
  exhaustiveJpegXl ? 600_000 : 15_000,
)
