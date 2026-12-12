import { readFile } from 'node:fs/promises'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { handler } from '../examples/migrations/lambda.ts'

describe('Lambda thumbnail example', () => {
  it('returns a decodable JPEG at the advertised size for the downloadable example', async () => {
    const jpegBase64 = await readFile(
      'docs-astro/public/assets/readme/whole-slide-viewer.jpg',
      'base64',
    )
    const response = await handler({ jpegBase64 })
    const thumbnail = sharp(Buffer.from(response.jpegBase64, 'base64'))
    expect(await thumbnail.metadata()).toMatchObject({ format: 'jpeg', width: 320, height: 197 })
    expect(await thumbnail.raw().toBuffer()).toHaveLength(320 * 197 * 3)
  })

  it('applies EXIF orientation and keeps small images at their display size', async () => {
    const input = await sharp({
      create: { width: 80, height: 40, channels: 3, background: 'navy' },
    })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer()
    const response = await handler({ jpegBase64: input.toString('base64') })
    const output = await sharp(Buffer.from(response.jpegBase64, 'base64')).metadata()
    expect(output).toMatchObject({ format: 'jpeg', width: 40, height: 80 })
    expect(output.exif).toBeUndefined()
  })

  it('rejects malformed events, invalid base64 and oversized payloads', async () => {
    await expect(handler(null)).rejects.toThrow(TypeError)
    await expect(handler({ jpegBase64: 42 })).rejects.toThrow(TypeError)
    await expect(handler({ jpegBase64: 'invalid!' })).rejects.toThrow(TypeError)
    await expect(handler({ jpegBase64: 'A'.repeat(4_000_004) })).rejects.toThrow(RangeError)
  })

  it('rejects a PNG sent as a JPEG', async () => {
    const png = await sharp({
      create: { width: 2, height: 2, channels: 3, background: 'white' },
    })
      .png()
      .toBuffer()
    await expect(handler({ jpegBase64: png.toString('base64') })).rejects.toMatchObject({
      code: 'UNSUPPORTED_FORMAT',
    })
  })
})
