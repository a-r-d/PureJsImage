import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, truncatedInput, unsupportedOperation } from '../../errors.ts'
import { MemorySource, readExactly } from '../../source.ts'
import type { ScientificAxisDescriptor, ScientificMetadataObject } from '../dataset.ts'
import type { ScientificOpenContext } from '../reader.ts'
import { createContiguousArrayDataset } from '../readers/interchange-shared.ts'

export type FieldVector = readonly [number, number, number]
export type FieldBasis = readonly [FieldVector, FieldVector, FieldVector]

const maxSampleBytes = 128 * 1024 * 1024
const chunkBytes = 65536

export const textHeader = (prefix: Uint8Array) => !prefix.includes(0)

export const fieldPrefix = async (context: Readonly<ScientificOpenContext>) => {
  const source = context.primary.source
  return new TextDecoder().decode(
    await readExactly(source, 0, Math.min(source.size, 4096), context),
  )
}

export const fieldNumber = (token: string | undefined) => {
  if (!token || token.length > 128 || !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eEdD][+-]?\d+)?$/u.test(token))
    throw invalidInput('Invalid scalar field number')
  const parsed = Number(token)
  if (Number.isFinite(parsed)) return parsed
  const value = Number(token.replace(/[dD]/u, 'e'))
  if (!Number.isFinite(value)) throw invalidInput('Nonfinite scalar field number')
  return value
}

export const fieldCount = (token: string | undefined) => {
  const n = Number(token)
  if (!token || !/^\+?\d+$/u.test(token) || !Number.isSafeInteger(n) || n < 1)
    throw invalidInput('Expected a positive scalar grid count')
  return n
}

export const fieldTriple = (line: string, parse = fieldNumber): FieldVector => {
  const tokens = line.trim().split(/\s+/u)
  if (tokens.length !== 3) throw invalidInput('Expected three scalar grid coordinates')
  return [parse(tokens[0]), parse(tokens[1]), parse(tokens[2])]
}

export const cellVolume = ([a, b, c]: FieldBasis) => {
  const result = Math.abs(
    a[0] * (b[1] * c[2] - b[2] * c[1]) -
      a[1] * (b[0] * c[2] - b[2] * c[0]) +
      a[2] * (b[0] * c[1] - b[1] * c[0]),
  )
  if (!Number.isFinite(result) || result === 0) throw invalidInput('Singular scalar field basis')
  return result
}

// Text grids have no sample offsets. Consume bounded text windows once and
// store only canonical samples. All grids in an XSF file share the byte cap.
export class FieldText {
  readonly #context: Readonly<ScientificOpenContext>
  readonly #decoder = new TextDecoder()
  #offset = 0
  #text = ''
  #position = 0
  #remaining = maxSampleBytes

  constructor(context: Readonly<ScientificOpenContext>) {
    throwIfAborted(context.signal)
    this.#context = context
    if (context.primary.source.size > 256 * 1024 * 1024)
      throw limitExceeded('Scalar field text exceeds 256 MiB')
  }

  async line(): Promise<string | undefined> {
    const source = this.#context.primary.source
    for (;;) {
      const end = this.#text.indexOf('\n', this.#position)
      if ((end < 0 ? this.#text.length : end) - this.#position > 1048576)
        throw limitExceeded('Scalar field line exceeds 1048576 characters')
      if (end >= 0) {
        const text = this.#text.slice(this.#position, end)
        this.#position = end + 1
        return text.trim()
      }
      const partial = this.#text.slice(this.#position)
      if (this.#offset === source.size) {
        this.#position = this.#text.length
        return partial ? partial.trim() : undefined
      }
      throwIfAborted(this.#context.signal)
      const count = Math.min(chunkBytes, source.size - this.#offset)
      const bytes = await readExactly(source, this.#offset, count, this.#context)
      if (!textHeader(bytes)) throw unsupportedOperation('Expected a text scalar field')
      this.#offset += count
      this.#text = partial + this.#decoder.decode(bytes, { stream: this.#offset < source.size })
      this.#position = 0
    }
  }

  async next(): Promise<string | undefined> {
    for (;;) {
      const line = await this.line()
      if (line === undefined || (line && !line.startsWith('#'))) return line
    }
  }

  async required(): Promise<string> {
    const line = await this.next()
    if (line === undefined) throw truncatedInput('Unexpected end of scalar field text')
    return line
  }

  async basis(): Promise<FieldBasis> {
    const vectors: FieldBasis = [
      fieldTriple(await this.required()),
      fieldTriple(await this.required()),
      fieldTriple(await this.required()),
    ]
    cellVolume(vectors)
    return vectors
  }

  async samples(counts: FieldVector) {
    const count = counts[0] * counts[1] * counts[2]
    if (!Number.isSafeInteger(count) || count * 8 > this.#remaining)
      throw limitExceeded('Scalar field samples exceed 128 MiB')
    const available =
      this.#context.primary.source.size - this.#offset + this.#text.length - this.#position
    if (2 * count - 1 > available) throw truncatedInput('Truncated scalar grid')
    this.#remaining -= count * 8
    const bytes = new Uint8Array(count * 8)
    const view = new DataView(bytes.buffer)
    let written = 0
    let sum = 0
    let correction = 0
    while (written < count) {
      const line = await this.required()
      let i = 0
      while (i < line.length) {
        while (i < line.length && line.charCodeAt(i) <= 32) i++
        if (i === line.length) break
        const start = i
        while (i < line.length && line.charCodeAt(i) > 32) i++
        if (written === count) throw invalidInput('Extra scalar grid samples')
        const value = fieldNumber(line.slice(start, i))
        view.setFloat64(written * 8, value)
        // Keep the charge integral stable for large grids and signed values.
        const term = value - correction
        const next = sum + term
        correction = next - sum - term
        sum = next
        written++
      }
    }
    throwIfAborted(this.#context.signal)
    return { source: new MemorySource(bytes), mean: sum / count }
  }
}

export const scalarGrid = (options: {
  readonly key: string
  readonly resourceId: string
  readonly source: MemorySource
  readonly origin: FieldVector
  readonly gridCounts: FieldVector
  readonly gridVectors: FieldBasis
  readonly fastest: 'x' | 'z'
  readonly lengthUnit?: string
  readonly valueUnit?: string
  readonly fields: ScientificMetadataObject
}) => {
  const { key, resourceId, source, origin, gridCounts, gridVectors, lengthUnit, valueUnit } =
    options
  cellVolume(gridVectors)
  const aligned = gridVectors.every((vector, i) => vector.every((n, j) => i === j || n === 0))
  const names = ['x', 'y', 'z'] as const
  const axes = names.map((id, i): ScientificAxisDescriptor => {
    const vector = gridVectors[i]
    if (!vector) throw invalidInput('Missing scalar field vector')
    return {
      id,
      kind: 'space',
      length: gridCounts[i] ?? 0,
      ...(lengthUnit ? { unit: lengthUnit } : {}),
      coordinates: aligned
        ? { type: 'linear', origin: origin[i] ?? 0, step: vector[i] ?? 0 }
        : { type: 'linear', origin: 0, step: Math.hypot(...vector) },
      calibration: {
        kind: 'derived',
        resourceId,
        locator: `${key}:gridVectors[${i}]`,
        ...(!aligned
          ? {
              note: 'Distance along the grid vector from the first point. Use the origin and all three grid vectors for Cartesian coordinates.',
            }
          : {}),
      },
    }
  })
  const [nx, ny, nz] = gridCounts
  const xFast = options.fastest === 'x'
  const metadata: ScientificMetadataObject = {
    [key]: {
      ...options.fields,
      origin,
      gridCounts,
      gridVectors,
      loopOrder: xFast ? ['z', 'y', 'x'] : names,
      ...(lengthUnit ? { lengthUnit } : {}),
    },
  }
  const dataset = createContiguousArrayDataset({
    source,
    dataOffset: 0,
    sourceSampleType: 'float64',
    sourceLittleEndian: false,
    axes,
    axisStrides: xFast ? [1, nx, nx * ny] : [ny * nz, nz, 1],
    planePairs: [
      ['x', 'y'],
      ['y', 'x'],
      ['x', 'z'],
      ['z', 'x'],
      ['y', 'z'],
      ['z', 'y'],
    ],
    components: [{ id: 'value', kind: 'scalar', ...(valueUnit ? { unit: valueUnit } : {}) }],
    metadata,
    limits: { maxRegionBytes: maxSampleBytes, maxReadOperations: 1048576, rowsPerBlock: 32 },
  })
  return { dataset, metadata }
}
