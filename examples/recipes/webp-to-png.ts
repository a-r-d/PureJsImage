import { createImageLibrary } from 'purejsimage'
import { pngCodec } from 'purejsimage/codecs/png'
import { webpCodec } from 'purejsimage/codecs/webp'

const images = createImageLibrary([webpCodec, pngCodec])

// In Node.js, convert a still WebP before rendering with @react-pdf/renderer.
// const logo = await webpToPng(webpBytes)
// <Image src={logo} />
export async function webpToPng(input: Uint8Array): Promise<Buffer> {
  const logo = await images.open(input, {
    limits: { maxInputBytes: 1_000_000, maxPixels: 100_000, maxFrames: 1 },
  })
  const png = await logo.png().toBuffer()
  return Buffer.isBuffer(png) ? png : Buffer.from(png.buffer, png.byteOffset, png.byteLength)
}
