import { createImageLibrary } from '../../../src/browser.ts'
import { pngCodec } from '../../../src/codec-entries/png.ts'
import { circle } from '../../../src/rgba.ts'
import { recordAction } from './recipe-events.ts'

const images = createImageLibrary([pngCodec])

// Draw a 96 × 48 landscape directly into RGBA memory.
const landscape = (dusk: boolean) => {
  const width = 96,
    height = 48
  const data = new Uint8Array(width * height * 4)
  const sky = dusk ? [85, 61, 158] : [24, 136, 179]
  const horizon = dusk ? [255, 141, 98] : [166, 242, 225]
  const far = dusk ? [149, 73, 135] : [62, 153, 161]
  const near = dusk ? [67, 48, 114] : [20, 93, 119]
  const shore = dusk ? [37, 30, 74] : [13, 56, 77]
  const sun = [255, 239, 169]
  for (let y = 0; y < height; y++) {
    const depth = (y - 30) / 18
    const t = y < 30 ? y / 30 : 0.74 - depth * 0.65
    const row = sky.map((value, i) => Math.round(value * (1 - t) + (horizon[i] ?? 0) * t))
    for (let x = 0; x < width; x++) {
      const ridge = Math.min(
        8 + Math.abs(x - 25) * 0.8,
        17 + Math.abs(x - 46) * 0.65,
        9 + Math.abs(x - 91) * 0.67,
      )
      const peaks = Math.min(
        14 + Math.abs(x - 11) * 0.65,
        20 + Math.abs(x - 38) * 0.52,
        18 + Math.abs(x - 84) * 0.5,
      )
      let color = row
      if (y < 30) {
        if ((x - 63) ** 2 + (y - 17) ** 2 < 64) color = sun
        if (y >= ridge) color = far
        if (y >= peaks) color = near
      } else if (Math.abs(x - 63) < 10 - depth * 5 && (x * 7 + y * 31) % 47 < 24 && y % 2 === 0)
        color = sun
      if (y > 25 + 0.4 * x || y > 25 + 0.6 * (width - x) || y >= 44 + 2 * Math.sin(x / 9))
        color = shore
      const i = (y * width + x) * 4
      data.set(color, i)
      data[i + 3] = 255
    }
  }
  return images.fromRaw(data, { width, height, format: 'rgba8', ownership: 'borrow' })
}

export const startPixelDemo = () => {
  const canvas = document.querySelector('#pixel-preview')
  const palette = document.querySelector('#pixel-palette')
  const kernel = document.querySelector('#pixel-kernel')
  const shape = document.querySelector('#pixel-shape')
  const download = document.querySelector('#pixel-save')
  const status = document.querySelector('#pixel-status')

  if (
    canvas instanceof HTMLCanvasElement &&
    palette instanceof HTMLSelectElement &&
    kernel instanceof HTMLSelectElement &&
    shape instanceof HTMLSelectElement &&
    download instanceof HTMLAnchorElement &&
    status instanceof HTMLElement
  ) {
    let generation = 0
    let url = ''
    const render = async () => {
      const job = ++generation
      download.removeAttribute('href')
      status.textContent = 'Rendering…'
      try {
        const source = landscape(palette.value === 'dusk')
        const round = shape.value === 'circle'
        const result = source.resize({
          width: round ? 288 : 576,
          height: 288,
          fit: 'cover',
          position: { x: 0.6, y: 0.5 },
          kernel: kernel.value === 'nearest' ? 'nearest' : 'bilinear',
        })
        const pixels = await result.toImageData()
        if (job !== generation) return
        if (round) {
          // Edit the same bytes that putImageData will draw.
          const { data, width, height } = pixels
          circle({
            data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
            width,
            height,
            stride: width * 4,
            format: 'rgba8',
            alpha: 'straight',
          })
        }
        canvas.width = pixels.width
        const context = canvas.getContext('2d')
        if (!context) throw new Error('2D Canvas unavailable')
        context.putImageData(pixels, 0, 0)
        const png = await images.fromCanvas(canvas).png().toBlob()
        if (job !== generation) return
        if (url) URL.revokeObjectURL(url)
        url = URL.createObjectURL(png)
        download.href = url
        status.textContent = `96 × 48 RGBA → ${pixels.width} × ${pixels.height} PNG · ${png.size.toLocaleString()} bytes`
        if (job > 1) recordAction('demo_success')
      } catch (error) {
        if (job === generation)
          status.textContent = error instanceof Error ? error.message : 'Could not create the PNG.'
      }
    }
    palette.addEventListener('change', render)
    kernel.addEventListener('change', render)
    shape.addEventListener('change', render)
    void render()
  }
}
