import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { bindImageSourceSignal, SourceReader } from '../../source.ts'
import type { ScientificAxisDescriptor } from '../dataset.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { createContiguousArrayDataset } from './interchange-shared.ts'
import { microscopyLimits, viewOf } from './microscopy-shared.ts'
import { arrayDocument } from './shared.ts'

export const gwyReaderDescriptor = Object.freeze({
  id: 'purejsimage/gwy',
  version: '1.0.0',
  format: 'Gwyddion GWY',
  extensions: Object.freeze(['gwy']),
  mediaTypes: Object.freeze(['application/x-gwyddion']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'multiple', axes: 'xy' }),
})

const signature = new TextEncoder().encode('GWYPGwyContainer\0')
const matchesHeader = (bytes: Uint8Array) => signature.every((value, i) => bytes[i] === value)

// https://gwyddion.net/documentation/user-guide-en/gwyfile-format.html
// Every object has its own byte extent. Parse only the container, image
// fields and SI units. Skip other objects without descending into them.
const openInput = (context: ScientificOpenContext) => {
  const reader = new SourceReader(
    bindImageSourceSignal(context.primary.source, context.signal),
    0,
    512,
  )
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  const scratch = new Uint8Array(65536)
  let textBudget = 2097152
  let items = 0
  const extent = (end: number, length: number) => {
    if (reader.position > end - length)
      throw invalidInput('GWY component exceeds its containing object')
  }
  const text = async (end: number, limit = 1024) => {
    let n = 0
    while (n < limit) {
      extent(end, 1)
      if (--textBudget < 0) throw limitExceeded('GWY metadata text exceeds 2 MiB')
      const b = reader.readBufferedByte() ?? (await reader.readByte())
      if (!b) {
        try {
          return decoder.decode(scratch.subarray(0, n))
        } catch {
          throw invalidInput('Invalid UTF-8 in GWY metadata')
        }
      }
      scratch[n++] = b
    }
    throw limitExceeded('GWY string exceeds size limit')
  }
  const uint = async (end: number) => {
    extent(end, 4)
    return viewOf(await reader.read(4)).getUint32(0, true)
  }
  const objectEnd = async (end: number, expected?: string) => {
    const name = await text(end)
    if (!/^[A-Za-z_]\w*$/u.test(name) || (expected && name !== expected))
      throw invalidInput('Unexpected GWY object type')
    const size = await uint(end)
    extent(end, size)
    return reader.position + size
  }
  async function* members(end: number) {
    const keys = new Set<string>()
    while (reader.position < end) {
      throwIfAborted(context.signal)
      if (++items > 32768) throw limitExceeded('GWY exceeds 32768 components')
      const key = await text(end)
      if (!key || keys.has(key)) throw invalidInput('Invalid or duplicate GWY component')
      keys.add(key)
      extent(end, 1)
      const type = String.fromCharCode(await reader.readByte())
      yield { key, type }
    }
  }
  const skip = async (end: number, type: string) => {
    if (!'bciqdsoCIQDSO'.includes(type)) throw unsupportedOperation('Unknown GWY component type')
    const kind = type.toLowerCase()
    const count = type === kind ? 1 : await uint(end)
    if (!count) throw invalidInput('Invalid empty GWY array')
    if (kind === 's' || kind === 'o') {
      if (type !== kind) items += count
      if (items > 32768) throw limitExceeded('GWY exceeds 32768 metadata items')
      for (let i = 0; i < count; i++) {
        if (kind === 's') await text(end, scratch.length)
        else {
          const next = await objectEnd(end)
          reader.skip(next - reader.position)
        }
      }
      return
    }
    const size = kind === 'd' || kind === 'q' ? 8 : kind === 'i' ? 4 : 1
    extent(end, count * size)
    reader.skip(count * size)
  }
  return { reader, extent, text, uint, objectEnd, members, skip }
}

type Input = ReturnType<typeof openInput>

const expectType = (actual: string, expected: string) => {
  if (actual !== expected) throw invalidInput('Wrong GWY component type')
}

const unit = async (input: Input, parent: number) => {
  const end = await input.objectEnd(parent, 'GwySIUnit')
  let value = ''
  for await (const { key, type } of input.members(end)) {
    if (key === 'unitstr') {
      expectType(type, 's')
      value = (await input.text(end, 256)).trim()
    } else await input.skip(end, type)
  }
  return value
}

const readField = async (input: Input, parent: number) => {
  const end = await input.objectEnd(parent, 'GwyDataField')
  let width = 0,
    height = 0,
    xreal = 0,
    yreal = 0,
    xoff = 0,
    yoff = 0
  let xyUnit = '',
    zUnit = '',
    count = 0,
    dataOffset = 0
  for await (const { key, type } of input.members(end)) {
    if (key === 'xres' || key === 'yres') {
      expectType(type, 'i')
      const size = await input.uint(end)
      if (!size || size > 0x7fffffff) throw invalidInput('Invalid GWY resolution')
      if (key === 'xres') width = size
      else height = size
    } else if (key === 'xreal' || key === 'yreal' || key === 'xoff' || key === 'yoff') {
      expectType(type, 'd')
      input.extent(end, 8)
      const value = viewOf(await input.reader.read(8)).getFloat64(0, true)
      if (!Number.isFinite(value)) throw invalidInput('Non-finite GWY calibration')
      if (key === 'xreal') xreal = value
      else if (key === 'yreal') yreal = value
      else if (key === 'xoff') xoff = value
      else yoff = value
    } else if (key === 'si_unit_xy' || key === 'si_unit_z') {
      expectType(type, 'o')
      const value = await unit(input, end)
      if (key === 'si_unit_xy') xyUnit = value
      else zUnit = value
    } else if (key === 'data') {
      expectType(type, 'D')
      count = await input.uint(end)
      dataOffset = input.reader.position
      input.extent(end, count * 8)
      input.reader.skip(count * 8)
    } else await input.skip(end, type)
  }
  if (!count || width * height !== count || xreal <= 0 || yreal <= 0)
    throw invalidInput('GWY data count, resolution or extent is invalid')
  return { width, height, xreal, yreal, xoff, yoff, xyUnit, zUnit, dataOffset }
}
type Field = Awaited<ReturnType<typeof readField>>

const axis = (
  id: 'x' | 'y',
  field: Field,
  index: number,
  resourceId: string,
): ScientificAxisDescriptor => {
  const length = id === 'x' ? field.width : field.height
  const offset = id === 'x' ? field.xoff : field.yoff
  const extent = id === 'x' ? field.xreal : field.yreal
  const step = extent / length
  if (!step || !Number.isFinite(offset + extent)) throw invalidInput('Invalid GWY coordinate range')
  return {
    id,
    kind: 'space',
    length,
    ...(field.xyUnit ? { unit: field.xyUnit } : {}),
    coordinates: { type: 'linear', origin: offset + step / 2, step },
    calibration: {
      kind: 'derived',
      resourceId,
      locator: `/${index}/data/${id}real`,
      formula: 'offset + (index + 0.5) * extent / resolution',
    },
  }
}

const readContainer = async (context: ScientificOpenContext) => {
  const input = openInput(context)
  const { reader } = input
  const size = context.primary.source.size
  if (size < signature.length || !matchesHeader(await reader.read(signature.length)))
    throw unsupportedOperation('Expected a GWYP GwyContainer session')
  const length = await input.uint(size)
  if (length !== size - reader.position) throw invalidInput('Incorrect GWY container size')
  const images = new Map<number, Field>()
  const masks = new Map<number, Field>()
  const titles = new Map<number, string>()
  for await (const { key, type } of input.members(size)) {
    const match = /^\/(0|[1-9]\d*)\/(data|mask|data\/title)$/u.exec(key)
    if (!match) {
      await input.skip(size, type)
      continue
    }
    const index = Number(match[1])
    if (index > 0x7fffffff) throw invalidInput('Invalid GWY channel number')
    if (match[2] === 'data/title') {
      expectType(type, 's')
      titles.set(index, (await input.text(size, 4096)).trim())
    } else {
      expectType(type, 'o')
      if (images.size + masks.size >= 1024) throw limitExceeded('GWY exceeds 1024 fields')
      const target = match[2] === 'data' ? images : masks
      target.set(index, await readField(input, size))
    }
  }
  for (const [index, mask] of masks) {
    const image = images.get(index)
    if (!image || image.width !== mask.width || image.height !== mask.height)
      throw invalidInput('GWY mask has no image of the same dimensions')
  }
  if (!images.size) throw unsupportedOperation('GWY session has no image fields')
  return { images, masks, titles }
}

export const gwyReader: ScientificReader = Object.freeze({
  descriptor: gwyReaderDescriptor,
  matchesHeader,
  async probe(context: Readonly<ScientificOpenContext>) {
    const bytes = await context.primary.source.read(0, signature.length, context)
    return { confidence: matchesHeader(bytes) ? 1 : 0 }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    const { source, id: resourceId } = context.primary
    const { images, masks, titles } = await readContainer(context)
    const datasets = []
    for (const [index, image] of [...images].sort(([a], [b]) => a - b)) {
      const title = titles.get(index) || `Image ${index}`
      const mask = masks.get(index)
      const axes = [axis('x', image, index, resourceId), axis('y', image, index, resourceId)]
      const fieldDataset = `field/${index}`
      const maskDataset = mask ? `mask/${index}` : null
      // Masks refer to the image's pixel grid. Some exporters copy the
      // image's Z unit into the mask. Preserve it only as reported metadata.
      for (const field of [image, mask]) {
        if (!field) continue
        const isMask = field === mask
        const dataset = createContiguousArrayDataset({
          source,
          axes,
          dataOffset: field.dataOffset,
          sourceSampleType: 'float64',
          sourceLittleEndian: true,
          components: [
            {
              id: isMask ? 'mask' : 'value',
              kind: 'scalar',
              ...(!isMask && field.zUnit ? { unit: field.zUnit } : {}),
            },
          ],
          metadata: { gwy: { index, title, fieldDataset, maskDataset, isMask, ...field } },
          limits: microscopyLimits,
        })
        datasets.push({
          id: isMask && maskDataset ? maskDataset : fieldDataset,
          name: isMask ? `${title} mask` : title,
          dataset,
        })
      }
    }
    return arrayDocument(context, gwyReaderDescriptor, datasets, {
      fields: images.size,
      masks: masks.size,
    })
  },
})
