import { deepStrictEqual } from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import * as memory from '../src/codecs/jpegxl-encoder-memory.ts'
import { limitExceeded } from '../src/errors.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { Uint8ArraySink } from '../src/sink.ts'
import { establishedJpegXlCodec } from './helpers/jpegxl-established-encoder.ts'
import {
  createFineAllocationPhoto,
  fineAllocationHeight,
  fineAllocationWidth,
} from './helpers/jpegxl-fine-photo.ts'
import { exhaustiveJpegXl } from './helpers/jpegxl-parity.ts'

// The complete original stream was independently reproduced in JXLENC-2231.
// Inject only the optional nine-Q allocation; keep the original 32-MiB cap.
// The established encoder owns this fallback; the public libjxl policy fits the cap.
it('retains original JPEG XL bytes when optional fine quantizer scratch is unavailable', async () => {
  const width = exhaustiveJpegXl ? fineAllocationWidth : 257,
    height = exhaustiveJpegXl ? fineAllocationHeight : 65
  const pixels = createFineAllocationPhoto(width, height)
  const digest = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')
  const inputHash = digest(pixels)
  if (exhaustiveJpegXl)
    expect(inputHash).toBe('6b878fb9d6c885283a4f7a29cd576b66327a0cd653112736455cbd1842a22bbc')
  const originalAllocate = memory.allocateJpegXlArray
  let rejectedMenus = 0
  const rejectMenu: typeof originalAllocate = (owner, arrayType, length) => {
    if (
      arrayType.BYTES_PER_ELEMENT === 8 &&
      length === Math.ceil(width / 8) * Math.ceil(height / 8) * 9
    ) {
      rejectedMenus++
      throw limitExceeded('Test optional JPEG XL nine-Q allocation')
    }
    return originalAllocate(owner, arrayType, length)
  }
  const allocation = vi.spyOn(memory, 'allocateJpegXlArray').mockImplementation(rejectMenu)
  const encode = async (maxWorkingBytes: number) => {
    const before = rejectedMenus
    const sink = new Uint8ArraySink()
    const encoder = await establishedJpegXlCodec.createEncoder?.(sink, {
      width,
      height,
      pixelFormat: 'rgba8',
      limits: defaultImageLimits,
      options: { mode: 'lossy', effort: 7, distance: 0.54, maxWorkingBytes },
      colorSemantics: {
        family: 'rgb',
        primaries: 'srgb',
        transfer: { kind: 'srgb' },
        matrix: 'identity',
        range: 'full',
        alpha: 'straight',
        provenance: 'container-signaled',
        renderingIntent: 'relative',
      },
    })
    if (!encoder) throw new Error('JPEG XL encoder is unavailable')
    await encoder.write({
      x: 0,
      y: 0,
      width,
      height,
      stride: width * 4,
      format: 'rgba8',
      data: pixels,
    })
    await encoder.finish()
    expect(rejectedMenus - before).toBe(1)
    expect(digest(pixels)).toBe(inputHash)
    if (
      !('managedLiveBytes' in encoder) ||
      !('managedLiveAllocations' in encoder) ||
      !('managedPeakBytes' in encoder)
    )
      throw new Error('JPEG XL ownership evidence is missing')
    expect(encoder.managedLiveBytes).toBe(0)
    expect(encoder.managedLiveAllocations).toBe(0)
    expect(encoder.managedPeakBytes).toBeLessThanOrEqual(maxWorkingBytes)
    return sink.toUint8Array()
  }
  try {
    const encoded = await encode(33_554_432)
    if (exhaustiveJpegXl) {
      // Both independent grids match after the same scratch refusal.
      expect(encoded.length).toBe(378055)
      expect(digest(encoded)).toBe(
        '597243d461eb35f541c04d6988ef744e785ad8d8196299e8d892c0549a98182f',
      )
    } else {
      // Reducing the working limit should leave the fallback stream unchanged.
      expect(encoded.length).toBeGreaterThan(0)
      deepStrictEqual(await encode(2_097_152), encoded)
    }
  } finally {
    allocation.mockRestore()
  }
}, 180_000)
