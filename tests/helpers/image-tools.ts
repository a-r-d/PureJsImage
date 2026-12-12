import { createImageLibrary, ImageError, Uint8ArraySink } from '../../src/browser.ts'
import { encodePngAnimation } from '../../src/browser-apng.ts'
import { jpegCodec, keepPhotoCredits } from '../../src/codec-entries/jpeg.ts'
import { pngCodec } from '../../src/codec-entries/png.ts'
import { createPlaceholder } from '../../src/placeholder.ts'
import { rasterizeSvg } from '../../src/svg/index.ts'
import { loadFont } from '../../src/text/index.ts'
import { textFontFixture } from '../text-font-fixture.ts'

const images = createImageLibrary([jpegCodec, pngCodec])

export async function canvasAnimation() {
  const canvas = document.createElement('canvas')
  canvas.width = 2
  canvas.height = 1
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Missing Canvas 2D')
  context.fillStyle = 'red'
  context.fillRect(0, 0, 2, 1)
  const first = context.getImageData(0, 0, 2, 1)
  context.clearRect(0, 0, 1, 1)
  const second = context.getImageData(0, 0, 2, 1)
  const frames = [
    { data: first.data, durationMs: 100 },
    { data: second.data, durationMs: 200 },
  ]
  const animation = encodePngAnimation(frames, { width: 2, height: 1, frameCount: 2, loop: 3 })
  const sink = new Uint8ArraySink()
  for await (const chunk of animation) await sink.write(chunk)
  await sink.close()
  const bytes = sink.toUint8Array()
  const selected = await images.open(bytes, { frame: 1 })
  return { bytes: Array.from(bytes), second: Array.from((await selected.toImageData()).data) }
}

export async function creditThumbnail(bytes: number[]) {
  const photo = await images.open(
    new File([Uint8Array.from(bytes)], 'photo.jpg', { type: 'image/jpeg' }),
  )
  const thumbnail = keepPhotoCredits(photo, ['copyright']).autoOrient().resize({ width: 8 })
  return Array.from(await thumbnail.jpeg().toUint8Array())
}

export async function chart() {
  // At 16px the fixture's A fills the top 8 × 8 pixels of the blue stripe.
  const svg = `<svg width="32" height="32">
    <rect width="32" height="32" fill="red"/>
    <rect x="24" y="8" width="8" height="24" fill="blue"/>
    <text x="24" y="8" font-size="16" fill="blue">A</text>
  </svg>`
  const raw = rasterizeSvg(svg, { font: loadFont(textFontFixture()) })
  const image = images.fromRaw(raw.data, raw)
  const png = await image.png().toBlob()
  return {
    bytes: Array.from(new Uint8Array(await png.arrayBuffer())),
    placeholder: await createPlaceholder(await images.open(png)),
  }
}

export function svgError(element: string) {
  try {
    rasterizeSvg(`<svg width="16" height="16">${element}</svg>`)
    return undefined
  } catch (error) {
    if (!(error instanceof ImageError)) throw error
    return error.code
  }
}
