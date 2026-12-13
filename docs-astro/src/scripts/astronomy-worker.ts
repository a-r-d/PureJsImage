import { createImageLibrary } from '../../../src/browser.ts'
import { pngCodec } from '../../../src/codec-entries/png.ts'
import { fitsTileDecoders } from '../../../src/scientific/astronomy/fits-tiles.ts'
import {
  type ScientificDataset,
  supportsScientificPlaneRead,
} from '../../../src/scientific/dataset.ts'
import {
  createFitsTanProjection,
  type FitsTanProjection,
} from '../../../src/scientific/formats/fits-tan.ts'
import { encodeFits } from '../../../src/scientific/formats/fits-writer.ts'
import { resolveNumericTileSource } from '../../../src/scientific/numeric-tile.ts'
import { scientificPaletteTable } from '../../../src/scientific/palettes.ts'
import {
  type ScientificDocument,
  ScientificReaderRegistry,
} from '../../../src/scientific/reader.ts'
import { asdfReader } from '../../../src/scientific/readers/asdf.ts'
import { createFitsReader } from '../../../src/scientific/readers/fits.ts'
import { createXisfReader } from '../../../src/scientific/readers/xisf.ts'
import { BlobSource, MemorySource } from '../../../src/source.ts'
import {
  type Display,
  type SkyImage,
  type SkyReply,
  type SkyRequest,
  spiralArm,
} from './astronomy-types.ts'
import { isDedicatedWorkerMessage } from './worker-message.ts'

const readers = new ScientificReaderRegistry([
  createFitsReader({
    maxInputBytes: 64 * 1024 * 1024,
    maxDecodedBytes: 128 * 1024 * 1024,
    tileDecoders: fitsTileDecoders,
  }),
  asdfReader,
  createXisfReader({ limits: { maxBlockBytes: 64 * 1024 * 1024 } }),
])
const png = createImageLibrary([pngCodec])
const send = (reply: SkyReply, transfer: ArrayBuffer[] = []) =>
  self.postMessage(reply, { transfer })

interface Selection {
  image: SkyImage
  arm: boolean
  layer: number
  values: Float64Array
  samples: Float64Array[]
  projection: FitsTanProjection | undefined
}

let source: ScientificDocument | undefined
const catalog: SkyImage[] = []
let selection: Selection | undefined
let display: Display | undefined

function projectionFor(dataset: ScientificDataset) {
  const header = dataset.descriptor.metadata?.['purejsimage:fits']
  if (!header || typeof header !== 'object' || !('cards' in header)) return
  const cards: unknown = header.cards
  if (
    !Array.isArray(cards) ||
    !cards.every(
      (card: unknown): card is { keyword: string } =>
        !!card && typeof card === 'object' && 'keyword' in card && typeof card.keyword === 'string',
    )
  )
    return
  try {
    return createFitsTanProjection({ cards })
  } catch {
    // A missing, unsupported, or invalid projection does not invalidate image data.
    return
  }
}

async function open(file: File) {
  if (file.size > 64 * 1024 * 1024) throw new Error('Choose a file up to 64 MiB.')
  source = await readers.open({
    primary: {
      id: 'observation',
      name: file.name,
      source:
        file.size <= 4 * 1024 * 1024
          ? new MemorySource(await file.arrayBuffer())
          : new BlobSource(file),
    },
  })
  for (const { id, name, descriptor } of source.datasets) {
    if (!supportsScientificPlaneRead(descriptor, ['x', 'y'])) continue
    const width = descriptor.axes.find((axis) => axis.id === 'x')?.length
    const height = descriptor.axes.find((axis) => axis.id === 'y')?.length
    if (!width || !height) continue
    const extra = descriptor.axes.find((axis) => axis.id !== 'x' && axis.id !== 'y')
    const components = descriptor.components
    catalog.push({
      id,
      name: name ?? id,
      width,
      height,
      layers: components.length > 1 ? components.length : (extra?.length ?? 1),
      unit: components[0]?.unit ?? '',
      sampleType: descriptor.sampleType,
      rgb:
        components[0]?.kind === 'red' &&
        components[1]?.kind === 'green' &&
        components[2]?.kind === 'blue',
    })
  }
  if (catalog.length === 0) throw new Error('This file has no supported image planes.')
  send({ type: 'catalog', images: catalog, format: source.format })
}

// Keep just the selected XY plane or three bands. The probe and FITS export share
// these numbers, even when the display clips highlights or changes color.
async function readBands(
  dataset: ScientificDataset,
  target: Float64Array,
  band: number,
  image: SkyImage,
  bands: number,
  arm: boolean,
) {
  const region = arm ? spiralArm : { x: 0, y: 0, width: image.width, height: image.height }
  const { components, axes, noDataValue } = dataset.descriptor
  const component = components.length > 1 ? band : 0
  const fixedIndices = axes
    .filter(({ id }) => id !== 'x' && id !== 'y')
    .map(({ id }, i) => ({ axisId: id, index: i === 0 && components.length === 1 ? band : 0 }))
  const tiles = resolveNumericTileSource(dataset, { targetSampleType: 'float64' })
  for await (const tile of tiles.readNumericTiles({
    ...region,
    displayAxes: ['x', 'y'],
    fixedIndices,
    targetSampleType: 'float64',
  })) {
    try {
      if (!(tile.data instanceof Float64Array)) throw new Error('Expected numeric image data.')
      const step = tile.layout === 'planar' ? 1 : tile.componentCount
      for (let i = 0; i < bands; i++) {
        const offset = (component + i) * (tile.planeStrideElements ?? 1)
        const first = i * (target.length / bands)
        for (let row = 0; row < tile.height; row++) {
          let start = offset + row * tile.rowStrideElements
          let end = first + (tile.y - region.y + row) * region.width + tile.x - region.x
          for (let x = 0; x < tile.width; x++, start += step) {
            const value = tile.data[start] ?? Number.NaN
            target[end++] = value === noDataValue ? Number.NaN : value
          }
        }
      }
    } finally {
      tile.release()
    }
  }
}

function distribution(values: Float64Array) {
  const stride = Math.ceil(values.length / 65536)
  const sorted = new Float64Array(Math.ceil(values.length / stride))
  let count = 0
  let min = Infinity
  let max = -Infinity
  for (let i = 0; i < values.length; i++) {
    const value = values[i] ?? Number.NaN
    if (!Number.isFinite(value)) continue
    min = Math.min(min, value)
    max = Math.max(max, value)
    if (i % stride === 0) sorted[count++] = value
  }
  // Keep the true endpoints even when sparse, valid pixels fall between samples.
  if (min > max) return new Float64Array()
  if (count < 2) return new Float64Array([min, max])
  const range = sorted.subarray(0, count).sort()
  range[0] = min
  range[count - 1] = max
  return range
}

async function readSelection(settings: Display): Promise<Selection> {
  const { dataset, layer, arm } = settings
  if (
    selection &&
    selection.image.id === dataset &&
    selection.layer === layer &&
    selection.arm === arm
  )
    return selection
  const original = catalog.find((entry) => entry.id === dataset)
  if (
    !original ||
    !source ||
    layer < -1 ||
    layer >= original.layers ||
    (layer === -1 && original.layers < 3)
  ) {
    throw new Error('Choose an available plane.')
  }
  const image = arm ? { ...original, width: spiralArm.width, height: spiralArm.height } : original
  const size = image.width * image.height
  const count = layer === -1 ? 3 : 1
  if (size > 4194304 || image.width > 8192 || image.height > 8192) {
    throw new Error('Choose an image up to 4,194,304 pixels and 8,192 pixels per side.')
  }
  if (size * count > 6291456)
    throw new Error('Choose a single plane for images over 2,097,152 pixels.')
  if (image.sampleType === 'int64' || image.sampleType === 'uint64') {
    throw new Error('This viewer cannot display 64-bit integer data exactly.')
  }
  selection = undefined
  const opened = await source.openDataset(dataset)
  const values = new Float64Array(size * count)
  const samples: Float64Array[] = []
  // XISF stores components together. Decode a compressed image only once.
  const together = opened.descriptor.components.length > 1
  if (together) await readBands(opened, values, Math.max(0, layer), image, count, arm)
  for (let i = 0; i < count; i++) {
    const plane = values.subarray(i * size, (i + 1) * size)
    if (!together) await readBands(opened, plane, count === 1 ? layer : i, image, 1, arm)
    samples.push(distribution(plane))
  }
  return { image, arm, layer, values, samples, projection: projectionFor(opened) }
}

// Resolve the stretch once per display change, outside the pixel loop.
function stretchTable(stretch: Display['stretch'], strength: number) {
  const table = new Uint8Array(65536)
  for (let i = 0; i < table.length; i++) {
    const linear = i / 65535
    const level =
      stretch === 'log'
        ? Math.log1p(linear * 999) / Math.log(1000)
        : stretch === 'asinh'
          ? Math.asinh(linear * strength) / Math.asinh(strength)
          : linear
    table[i] = Math.round(255 * level)
  }
  return table
}

function render({ image, values, samples }: Selection, settings: Display) {
  const { width, height } = image
  const pixels = new Uint8ClampedArray(width * height * 4)
  const histogram = samples.map(() => new Uint32Array(64))
  const levels = stretchTable(settings.stretch, settings.strength)
  const palette = settings.layer === -1 ? undefined : scientificPaletteTable(settings.palette)
  const flip = source?.format === 'FITS'
  for (let channel = 0; channel < samples.length; channel++) {
    const sorted = samples[channel]
    const bins = histogram[channel]
    if (!sorted || !bins) continue
    let min = sorted[Math.round(((sorted.length - 1) * settings.black) / 100)] ?? 0
    let max = sorted[Math.round(((sorted.length - 1) * settings.white) / 100)] ?? 0
    if (min === max) {
      min = sorted[0] ?? 0
      max = sorted.at(-1) ?? 0
    }
    const span = max - min || 1
    let index = channel * width * height
    for (let row = 0; row < height; row++) {
      let out = (flip ? height - 1 - row : row) * width * 4
      for (let x = 0; x < width; x++, out += 4) {
        const value = values[index++] ?? Number.NaN
        if (channel === 0) pixels[out + 3] = 255
        if (!Number.isFinite(value)) continue
        const linear = Math.min(1, Math.max(0, (value - min) / span))
        const level = levels[Math.round(linear * 65535)] ?? 0
        bins[level >> 2] = (bins[level >> 2] ?? 0) + 1
        if (palette) {
          pixels[out] = palette[level * 3] ?? 0
          pixels[out + 1] = palette[level * 3 + 1] ?? 0
          pixels[out + 2] = palette[level * 3 + 2] ?? 0
        } else pixels[out + channel] = level
      }
    }
  }
  return { pixels, histogram }
}

async function save(active: Selection, settings: Display, format: 'png' | 'fits') {
  const { width, height, unit } = active.image
  if (format === 'png') {
    const { pixels } = render(active, settings)
    return png
      .fromRaw(new Uint8Array(pixels.buffer), {
        width,
        height,
        format: 'rgba8',
        ownership: 'borrow',
      })
      .png()
      .toBlob()
  }
  const bytes = await encodeFits({
    dimensions: active.layer === -1 ? [width, height, 3] : [width, height],
    values: active.values,
    header: {
      ORIGIN: 'PureJsImage',
      ...(/^[A-Za-z0-9 ./^()*_-]{1,60}$/u.test(unit) ? { BUNIT: unit } : {}),
    },
  })
  return new Blob([bytes], { type: 'application/fits' })
}

function validRequest(value: unknown): value is SkyRequest {
  if (value instanceof File) return true
  if (!value || typeof value !== 'object' || !('type' in value)) return false
  if (value.type === 'save')
    return 'format' in value && (value.format === 'png' || value.format === 'fits')
  if (value.type === 'probe')
    return (
      'x' in value && 'y' in value && Number.isSafeInteger(value.x) && Number.isSafeInteger(value.y)
    )
  return (
    value.type === 'render' &&
    'arm' in value &&
    typeof value.arm === 'boolean' &&
    'dataset' in value &&
    typeof value.dataset === 'string' &&
    'layer' in value &&
    Number.isSafeInteger(value.layer) &&
    'black' in value &&
    typeof value.black === 'number' &&
    value.black >= 0 &&
    value.black <= 50 &&
    'white' in value &&
    typeof value.white === 'number' &&
    value.white > 50 &&
    value.white <= 100 &&
    'strength' in value &&
    typeof value.strength === 'number' &&
    value.strength >= 1 &&
    value.strength <= 100 &&
    'stretch' in value &&
    (value.stretch === 'linear' || value.stretch === 'log' || value.stretch === 'asinh') &&
    'palette' in value &&
    (value.palette === 'grayscale' ||
      value.palette === 'viridis' ||
      value.palette === 'inferno' ||
      value.palette === 'magma')
  )
}

self.addEventListener('message', async (event: MessageEvent<unknown>) => {
  if (!isDedicatedWorkerMessage(event) || !validRequest(event.data)) return
  const request = event.data
  try {
    if (request instanceof File) await open(request)
    else if (request.type === 'render') {
      selection = await readSelection(request)
      display = request
      const rendered = render(selection, display)
      send({ type: 'rendered', ...rendered }, [rendered.pixels.buffer])
    } else if (request.type === 'probe' && selection) {
      const { width, height } = selection.image
      const { x, y } = request
      if (x >= 0 && x < width && y >= 0 && y < height) {
        const data = selection.values
        const values = selection.samples.map(
          (_, i) => data[(i * height + y) * width + x] ?? Number.NaN,
        )
        let sky: { ra: number; dec: number } | undefined
        try {
          sky = selection.projection?.pixelToSky(
            x + (selection.arm ? spiralArm.x : 0),
            y + (selection.arm ? spiralArm.y : 0),
          )
        } catch {
          // A bad coordinate transform should leave the pixel probe available.
        }
        send({ type: 'sample', x, y, values, sky })
      }
    } else if (request.type === 'save' && selection && display) {
      const blob = await save(selection, display, request.format)
      send({ type: 'download', blob, format: request.format })
    }
  } catch (cause) {
    send({
      type: 'error',
      message: cause instanceof Error ? cause.message : 'Could not process this file.',
    })
  }
})
