import { describe, expect, it, vi } from 'vitest'
import { openImage, openInlineDataset } from './helpers/xisf-inline.ts'

describe('XISF inline bytes', () => {
  it('reads the final crop across the native base64 cutoff and without atob', async () => {
    const check = async (width: number) => {
      const bytes = Buffer.alloc(width)
      bytes.set([4, 7, 255], width - 3)
      const data = bytes.toString('base64')
      await expect(openInlineDataset('base64', data, width - 1, width)).rejects.toMatchObject({
        code: 'LIMIT_EXCEEDED',
      })
      const ds = await openInlineDataset('base64', data, width, width)
      expect(ds.descriptor.metadata?.['purejsimage:xisf']).toMatchObject({
        location: 'inline:base64',
      })
      const crop = { displayAxes: ['x', 'y'], fixedIndices: [], x: width - 3, width: 3 } as const
      const samples: number[] = []
      for await (const block of ds.readPlane(crop)) {
        samples.push(...block.data)
        block.release?.()
      }
      expect(samples).toEqual([4, 7, 255])
    }
    const native = 'fromBase64' in Uint8Array && typeof Uint8Array.fromBase64 === 'function'
    const fallback = vi.spyOn(globalThis, 'atob')
    try {
      await check(1_048_576)
      expect(fallback).toHaveBeenCalledTimes(native ? 0 : 1)
      fallback.mockClear()
      await check(1_048_577)
      expect(fallback).toHaveBeenCalledTimes(1)
    } finally {
      fallback.mockRestore()
    }
    if (native) {
      vi.stubGlobal('atob', undefined)
      try {
        await check(1_048_577)
      } finally {
        vi.unstubAllGlobals()
      }
    }
  })

  it('keeps the block limit, XML whitespace and forgiving base64 endings', async () => {
    for (const data of ['AQI=', 'A Q\tI\r\n=', 'AQI', 'AQJ=', 'AQJ']) {
      await expect(openImage('base64', data, 2)).resolves.toEqual([1, 2])
      await expect(openImage('base64', data, 1)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    }
    await expect(openImage('hex', ' A\tb\r\n0F', 2)).resolves.toEqual([171, 15])
    await expect(openImage('hex', 'Ab0F', 1)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
  })

  it('preserves error codes and validation order on malformed data', async () => {
    for (const data of ['AQI==', 'A=QI', 'A', 'A-_B', 'AQI!', 'A\u00a0QI', 'ＡQI=']) {
      await expect(openImage('base64', data, 8)).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        message: 'Invalid XISF base64 data',
      })
    }
    // The original base64 path preflights size before decoding. Hex validates first.
    await expect(openImage('base64', 'AQI!', 1)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' })
    for (const data of ['abc', 'abcd!', '012g']) {
      await expect(openImage('hex', data, 1)).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        message: 'Invalid XISF hex data',
      })
    }
  })
})
