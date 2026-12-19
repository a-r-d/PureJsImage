import { isDedicatedWorkerMessage } from './worker-message.ts'

interface Pixels {
  width: number
  height: number
  data: Uint8Array
}

// The same six petals in all three examples. Only the matte changes.
function flower(matte: string): Pixels {
  const width = 360
  const data = new Uint8Array(width * width * 4)
  for (let y = 0; y < width; y++) {
    for (let x = 0; x < width; x++) {
      const radius = Math.hypot(x - 180, y - 180)
      const angle = Math.atan2(y - 180, x - 180)
      const edge = 121 + 30 * Math.sin(angle * 6 + radius / 30)
      const coverage = Math.min(1, Math.max(0, Math.min(edge - radius, radius - 30) / 15))
      const alpha = Math.round(coverage * 255)
      const weight = matte === 'clean' ? 1 : alpha / 255
      const white = matte === 'light' ? 255 - alpha : 0
      const t = (angle + radius / 65) * 3
      const i = (y * width + x) * 4
      data[i] = white + Math.round(weight * (165 + 83 * Math.cos(t)))
      data[i + 1] = white + Math.round(weight * (90 + 48 * Math.sin(t)))
      data[i + 2] = white + Math.round(weight * (192 - 59 * Math.cos(t)))
      data[i + 3] = alpha
    }
  }
  return { width, height: width, data }
}

const element = <T extends HTMLElement = HTMLElement>(
  selector: string,
  root: ParentNode = document,
) => {
  const node = root.querySelector<T>(selector)
  if (!node) throw new Error(`Missing ${selector}`)
  return node
}
const straight = (color: number, alpha: number, background: number) =>
  Math.round((color * alpha + background * (255 - alpha)) / 255)
const premultiplied = (color: number, alpha: number, background: number) =>
  Math.min(color, alpha) + Math.round((background * (255 - alpha)) / 255)
const mask = (_color: number, alpha: number) => alpha
const rgb = (color: number) => color

export function startAlphaDebugger() {
  const file = element<HTMLInputElement>('#alpha-file')
  const example = element<HTMLSelectElement>('#alpha-example')
  const mode = element<HTMLSelectElement>('#alpha-mode')
  const xInput = element<HTMLInputElement>('#alpha-x')
  const yInput = element<HTMLInputElement>('#alpha-y')
  const edge = element<HTMLButtonElement>('#alpha-edge')
  const error = element('#alpha-error')
  const source = element('#alpha-source')
  const loading = element('#alpha-loading')
  const detail = element<HTMLCanvasElement>('#alpha-detail')
  const channels = document.querySelectorAll<HTMLElement>('.debugger .rgba dd')
  const previews = Array.from(
    document.querySelectorAll<HTMLElement>('.debugger .preview'),
    (root) => ({
      button: element<HTMLButtonElement>('.picker', root),
      canvas: element<HTMLCanvasElement>('canvas', root),
      marker: element('.marker', root),
      color: element<HTMLInputElement>('input', root),
      hex: element('.hex', root),
      result: element('.result', root),
    }),
  )

  let pixels = flower('dark')
  let x = 0
  let y = 0
  let best = 0
  let worker: Worker | undefined

  const blend = () => {
    switch (mode.value) {
      case 'premultiplied':
        return premultiplied
      case 'mask':
        return mask
      case 'rgb':
        return rgb
      default:
        return straight
    }
  }

  // Use decoded bytes for the readout. A canvas round trip loses hidden RGB.
  function paint(canvas: HTMLCanvasElement, background: number, magnify: boolean) {
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('2D canvas unavailable')
    const { data, width, height } = pixels
    const image = ctx.createImageData(canvas.width, canvas.height)
    const output = image.data
    const channel = blend()
    for (let row = 0; row < canvas.height; row++) {
      const sy = magnify ? y + row - 4 : Math.floor(((row + 0.5) * height) / canvas.height)
      if (sy < 0 || sy >= height) continue
      for (let col = 0; col < canvas.width; col++) {
        const sx = magnify ? x + col - 4 : Math.floor(((col + 0.5) * width) / canvas.width)
        if (sx < 0 || sx >= width) continue
        const i = (sy * width + sx) * 4
        const j = (row * canvas.width + col) * 4
        const a = data[i + 3] ?? 0
        output[j] = channel(data[i] ?? 0, a, background >> 16)
        output[j + 1] = channel(data[i + 1] ?? 0, a, (background >> 8) & 255)
        output[j + 2] = channel(data[i + 2] ?? 0, a, background & 255)
        output[j + 3] = 255
      }
    }
    ctx.putImageData(image, 0, 0)
  }

  const background = (color: HTMLInputElement) => Number.parseInt(color.value.slice(1), 16)
  const coordinate = (value: number, size: number) =>
    Number.isFinite(value) ? Math.min(size - 1, Math.max(0, Math.floor(value))) : 0

  function pick(column: number, row: number) {
    const { width, height, data } = pixels
    x = coordinate(column, width)
    y = coordinate(row, height)
    xInput.value = String(x)
    yInput.value = String(y)
    const i = (y * width + x) * 4
    const rgba = data.subarray(i, i + 4)
    channels.forEach((node, c) => {
      node.textContent = String(rgba[c])
    })
    const alpha = rgba[3] ?? 0
    const max = Math.max(rgba[0] ?? 0, rgba[1] ?? 0, rgba[2] ?? 0)
    element('#alpha-pixel').textContent =
      alpha === 0
        ? max
          ? 'Transparent. RGB is hidden.'
          : 'Transparent black.'
        : alpha === 255
          ? 'Opaque. The background has no effect.'
          : `${((100 * alpha) / 255).toFixed(1)}% opaque. ${max > alpha ? 'A channel exceeds alpha, ruling out ordinary premultiplied bytes here.' : 'These values fit either convention.'}`
    const channel = blend()
    for (const { color, marker, result } of previews) {
      marker.style.left = `${(100 * (x + 0.5)) / width}%`
      marker.style.top = `${(100 * (y + 0.5)) / height}%`
      const bg = background(color)
      let hex = ''
      for (let c = 0; c < 3; c++) {
        const value = channel(rgba[c] ?? 0, alpha, (bg >> (16 - 8 * c)) & 255)
        hex += value.toString(16).padStart(2, '0')
      }
      result.textContent = `→ #${hex.toUpperCase()}`
    }
    const first = previews[0]
    if (first) paint(detail, background(first.color), true)
  }

  function draw() {
    const { width, height } = pixels
    const scale = Math.min(1, 800 / Math.max(width, height))
    for (const { button, color, hex, canvas } of previews) {
      color.disabled = mode.value === 'mask' || mode.value === 'rgb'
      button.style.width = `${100 * Math.min(1, width / height)}%`
      canvas.width = Math.max(1, Math.round(width * scale))
      canvas.height = Math.max(1, Math.round(height * scale))
      canvas.style.imageRendering = Math.max(width, height) < 360 ? 'pixelated' : 'auto'
      paint(canvas, background(color), false)
      hex.textContent = color.value.toUpperCase()
    }
    element('#alpha-explain').textContent =
      mode.value === 'premultiplied'
        ? 'This preview assumes the RGB bytes already include alpha. It clips channels above alpha before adding the background. A brighter edge alone cannot prove a file was premultiplied.'
        : mode.value === 'mask'
          ? 'Both previews show opacity alone, from black (0) to white (255).'
          : mode.value === 'rgb'
            ? 'Both previews show decoded color at full opacity. The background has no effect.'
            : 'Straight alpha weights RGB by opacity and adds the remaining share of the background. Try “Assume premultiplied” if a pale background reveals a dark outline.'
    pick(x, y)
  }

  const findEdge = () => pick(best % pixels.width, Math.floor(best / pixels.width))
  function inspect(image: Pixels, name: string) {
    pixels = image
    const { width, height, data } = image
    let transparent = 0
    let opaque = 0
    let distance = 256
    let over = 0
    best = 0
    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3] ?? 0
      if (a === 0) transparent++
      else if (a === 255) opaque++
      else {
        if (Math.max(data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0) > a) over++
        if (Math.abs(a - 128) < distance) {
          distance = Math.abs(a - 128)
          best = i / 4
        }
      }
    }
    const partial = width * height - transparent - opaque
    source.textContent = `${name} · ${width} × ${height} px`
    element('#alpha-clear').textContent = transparent.toLocaleString('en-US')
    element('#alpha-partial').textContent = partial.toLocaleString('en-US')
    element('#alpha-solid').textContent = opaque.toLocaleString('en-US')
    element('#alpha-report').textContent =
      opaque === width * height
        ? 'Every pixel is opaque. A black background here is part of the decoded image.'
        : transparent === width * height
          ? 'Every pixel is transparent. Use “Ignore alpha” to look for hidden color.'
          : !partial
            ? 'Transparency is all or nothing. No partially transparent pixels to test.'
            : over
              ? `${over.toLocaleString('en-US')} of the partially transparent pixels have a channel above alpha. This rules out ordinary premultiplied RGBA8 for those pixels.`
              : 'Every partial pixel has RGB channels at or below alpha. Both premultiplied colors and dark straight colors can produce this result.'
    xInput.max = String(width - 1)
    yInput.max = String(height - 1)
    edge.disabled = !partial
    error.textContent = ''
    x = best % width
    y = Math.floor(best / width)
    draw()
  }

  for (const { button, color } of previews) {
    color.addEventListener('change', draw)
    button.addEventListener('click', (event) => {
      if (!event.detail) {
        findEdge()
        return
      }
      const bounds = button.getBoundingClientRect()
      pick(
        ((event.clientX - bounds.left) * pixels.width) / bounds.width,
        ((event.clientY - bounds.top) * pixels.height) / bounds.height,
      )
    })
    button.addEventListener('keydown', (event) => {
      switch (event.key) {
        case 'ArrowRight':
          pick(x + 1, y)
          break
        case 'ArrowLeft':
          pick(x - 1, y)
          break
        case 'ArrowUp':
          pick(x, y - 1)
          break
        case 'ArrowDown':
          pick(x, y + 1)
          break
        default:
          return
      }
      event.preventDefault()
    })
  }
  xInput.addEventListener('change', () => pick(xInput.valueAsNumber, y))
  yInput.addEventListener('change', () => pick(x, yInput.valueAsNumber))
  edge.addEventListener('click', findEdge)
  mode.addEventListener('change', draw)
  function stopDecoding() {
    worker?.terminate()
    worker = undefined
    loading.textContent = ''
  }

  example.addEventListener('change', () => {
    stopDecoding()
    inspect(flower(example.value), 'Example flower')
  })

  element('#alpha-open').addEventListener('click', () => file.click())
  file.addEventListener('change', () => {
    const input = file.files?.[0]
    if (!input) return
    file.value = ''
    stopDecoding()
    if (input.size > 16 * 1024 * 1024) {
      error.textContent = 'Choose a file no larger than 16 MiB.'
      return
    }
    error.textContent = ''
    const decoding = new Worker(new URL('./alpha-debugger-worker-entry.ts', import.meta.url), {
      type: 'module',
    })
    worker = decoding
    loading.textContent = 'Reading pixels locally…'
    decoding.onerror = () => {
      if (decoding !== worker) return
      stopDecoding()
      error.textContent = 'Could not start the image decoder. Reload the page and try again.'
    }
    decoding.onmessage = (event: MessageEvent<unknown>) => {
      if (decoding !== worker || !isDedicatedWorkerMessage(event)) return
      stopDecoding()
      const value = event.data
      if (typeof value === 'string') {
        error.textContent = value
        return
      }
      if (
        value &&
        typeof value === 'object' &&
        'data' in value &&
        value.data instanceof Uint8Array &&
        'width' in value &&
        typeof value.width === 'number' &&
        'height' in value &&
        typeof value.height === 'number' &&
        value.data.length === value.width * value.height * 4
      ) {
        example.value = 'file'
        inspect({ data: value.data, width: value.width, height: value.height }, input.name)
      }
    }
    decoding.postMessage(input)
  })

  inspect(pixels, 'Example flower')
}
