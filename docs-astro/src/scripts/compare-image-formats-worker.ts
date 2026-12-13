import { createImageLibrary, ImageError } from '../../../src/browser.ts'
import { jpegCodec } from '../../../src/codec-entries/jpeg.ts'
import { pngCodec } from '../../../src/codec-entries/png.ts'
import { webpCodec } from '../../../src/codec-entries/webp.ts'
import { isDedicatedWorkerMessage } from './worker-message.ts'

const images = createImageLibrary([pngCodec, jpegCodec, webpCodec])
const limits = {
  maxInputBytes: 8 * 1024 * 1024,
  maxWidth: 8192,
  maxHeight: 8192,
  maxPixels: 16_000_000,
  maxDecodedBytes: 128_000_000,
  maxFrames: 1,
}

export interface ComparisonOutput {
  readonly file: Blob
  readonly preview: ImageData
  readonly difference?: ImageData
}
export type ComparisonResult =
  | { error: string }
  | { png: ComparisonOutput; jpeg: ComparisonOutput; webp: ComparisonOutput }

// Smooth tones, sharp edges and fine ripples make different compression artifacts visible.
function lake() {
  const canvas = new OffscreenCanvas(768, 480)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas unavailable')
  const sky = ctx.createLinearGradient(0, 0, 0, 480)
  sky.addColorStop(0, '#433573')
  sky.addColorStop(0.32, '#ef7791')
  sky.addColorStop(0.55, '#ffcc84')
  sky.addColorStop(0.68, '#de8190')
  sky.addColorStop(1, '#383673')
  ctx.fillStyle = sky
  ctx.fillRect(0, 0, 768, 480)
  ctx.fillStyle = '#fff4bb'
  ctx.beginPath()
  ctx.arc(475, 173, 82, 0, Math.PI * 2)
  ctx.fill()

  let seed = 44
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
  for (const [layer, color] of ['#be5877', '#874778', '#513665', '#27244e'].entries()) {
    ctx.fillStyle = color
    ctx.beginPath()
    const base = 260 + layer * 10
    ctx.moveTo(0, base)
    for (let x = 0; x <= 768; x++) {
      const height = Math.abs(x - 458) * (0.46 - layer * 0.081)
      const detail =
        0.68 +
        0.22 * Math.sin(x / 61 + layer * 2) +
        0.14 * Math.cos(x / 23 - layer) +
        0.05 * Math.sin(x / 7) +
        random() * 0.04
      ctx.lineTo(x, base - height * detail - (3 - layer) * 14)
    }
    ctx.lineTo(768, base)
    ctx.fill()
  }
  for (let i = 0; i < 1800; i++) {
    const x = random() * 768
    const y = 291 + random() * 189
    ctx.fillStyle = Math.abs(x - 465) < random() * 94 ? '#ffdf95' : '#4a2f70'
    ctx.globalAlpha = (random() * (480 - y)) / 215
    ctx.fillRect(x, y, random() * 32, 1 + random() * 2)
  }
  ctx.globalAlpha = 1
  ctx.fillStyle = '#161738'
  for (let x = 0; x < 768; x += 4) {
    const edge = Math.max(0, 320 - x, x - 540)
    const y = 490 - edge * 0.52
    const height = edge * random() * 0.51
    ctx.fillRect(x, y, 5, 480)
    for (let branch = 1; branch <= 6; branch++) {
      const radius = height * (branch + 2) * 0.021
      const base = y - height + (branch * height) / 6
      ctx.beginPath()
      ctx.moveTo(x - radius, base + 2)
      ctx.lineTo(x, base - radius * 3)
      ctx.lineTo(x + radius, base + 2)
      ctx.fill()
    }
  }
  return images.fromCanvas(canvas)
}

async function encode(file: File | null, quality: number) {
  const source = file ? await images.open(file, { limits }) : lake()
  const pixels = await source
    .autoOrient()
    .resize({ width: 960, height: 960, fit: 'inside', withoutEnlargement: true })
    .convertPixelFormat({
      format: 'rgb8',
      alphaRemoval: { mode: 'background', background: '#ffffff' },
    })
    .toRaw()
  if (pixels.format !== 'rgb8') throw new Error('Expected RGB pixels')
  const input = images.fromRaw(pixels.data, {
    width: pixels.width,
    height: pixels.height,
    format: 'rgb8',
    ownership: 'borrow',
  })
  const reference = await input.png().toBlob()
  const png = { file: reference, preview: await (await images.open(reference)).toImageData() }
  async function compare(encoded: Blob) {
    const preview = await (await images.open(encoded)).toImageData()
    const difference = new ImageData(preview.width, preview.height)
    for (let i = 0; i < preview.data.length; i++) {
      difference.data[i] =
        i % 4 === 3 ? 255 : 8 * Math.abs((png.preview.data[i] ?? 0) - (preview.data[i] ?? 0))
    }
    return { file: encoded, preview, difference }
  }
  const jpeg = await compare(await input.jpeg({ quality }).toBlob())
  const webp = await compare(await input.webp({ quality, lossless: false }).toBlob())
  self.postMessage({ png, jpeg, webp } satisfies ComparisonResult, {
    transfer: [
      png.preview.data.buffer,
      jpeg.preview.data.buffer,
      webp.preview.data.buffer,
      jpeg.difference.data.buffer,
      webp.difference.data.buffer,
    ],
  })
}

self.addEventListener('message', (event: MessageEvent<unknown>) => {
  const data = event.data
  if (
    !isDedicatedWorkerMessage(event) ||
    !data ||
    typeof data !== 'object' ||
    !('file' in data) ||
    !(data.file === null || data.file instanceof File) ||
    !('quality' in data) ||
    typeof data.quality !== 'number' ||
    !Number.isInteger(data.quality) ||
    data.quality < 1 ||
    data.quality > 100
  )
    return
  void encode(data.file, data.quality).catch((error: unknown) => {
    self.postMessage({
      error:
        error instanceof ImageError && error.code === 'LIMIT_EXCEEDED'
          ? 'Choose a still image up to 8 MiB, 16 megapixels and 8192 pixels per side.'
          : 'Could not compare this image. Try another still JPEG, PNG or WebP.',
    } satisfies ComparisonResult)
  })
})
