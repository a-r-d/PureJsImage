import { createJimp } from '@jimp/core'
import { defaultFormats, defaultPlugins } from 'jimp'
import { createImageLibrary } from 'purejsimage'
import { webpCodec } from 'purejsimage/codecs/webp'

const images = createImageLibrary([webpCodec])
const limits = { maxInputBytes: 16_000_000, maxPixels: 4_000_000, maxFrames: 1 }
type Bitmap = { data: Buffer; width: number; height: number }
type Options = { lossless?: boolean; quality?: number }

function webp() {
  return {
    mime: 'image/webp' as const,
    hasAlpha: true,
    async decode(input: Buffer) {
      const image = await images.open(input, { limits })
      // A valid VP8X animation can have just one frame and pass maxFrames.
      if (input.toString('ascii', 12, 16) === 'VP8X' && ((input[20] ?? 0) & 0x02) !== 0)
        throw new Error('This Jimp format only reads still WebP images')
      const raw = await image.toRaw({ format: 'rgba8' })
      if (raw.format !== 'rgba8' || raw.stride !== raw.width * 4)
        throw new Error('Expected packed RGBA8 pixels')
      const data = Buffer.from(raw.data.buffer, raw.data.byteOffset, raw.data.byteLength)
      return { data, width: raw.width, height: raw.height }
    },
    async encode({ data, width, height }: Bitmap, options: Options = {}) {
      // Wait for getBuffer() before modifying the Jimp image again.
      const image = images.fromRaw(data, {
        width,
        height,
        format: 'rgba8',
        alpha: 'straight',
        ownership: 'borrow',
        limits,
      })
      const bytes = await image.webp(options).toBuffer()
      return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    },
  }
}

// Jimp 2.3's PNG decodeFrames can return loop: undefined under strict optional
// types. Keep the factories intact and infer the class from the still image API.
type StillFormat<T> = T extends () => infer Format ? () => Omit<Format, 'decodeFrames'> : never
const formats: (StillFormat<(typeof defaultFormats)[number]> | typeof webp)[] = [
  ...defaultFormats,
  webp,
]

export const JimpWithWebp = createJimp({
  formats,
  plugins: defaultPlugins,
})
