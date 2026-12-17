import { throwIfAborted } from '../../abort.ts'
import {
  ImageError,
  invalidInput,
  limitExceeded,
  truncatedInput,
  unsupportedOperation,
} from '../../errors.ts'
import { bindImageSourceSignal, MemorySource, SourceReader } from '../../source.ts'
import type { ScientificAxisDescriptor, ScientificMetadataObject } from '../dataset.ts'
import type {
  ScientificOpenContext,
  ScientificReader,
  ScientificReaderDescriptor,
} from '../reader.ts'
import { createContiguousArrayDataset } from './interchange-shared.ts'
import { resourceHasHint, singleDatasetDocument } from './shared.ts'

export interface GaussianCubeReaderOptions {
  readonly limits?: {
    readonly maxInputBytes?: number
    readonly maxDecodedBytes?: number
    readonly maxAtoms?: number
  }
  /** All-negative grid counts use the angstrom convention by default. No coordinates are rescaled. */
  readonly negativeGridUnit?: 'angstrom' | 'bohr'
}

export const gaussianCubeReaderDescriptor: ScientificReaderDescriptor = Object.freeze({
  id: 'purejsimage/gaussian-cube',
  version: '1.0.0',
  format: 'Gaussian Cube',
  extensions: Object.freeze(['cube', 'cub']),
  mediaTypes: Object.freeze(['chemical/x-gaussian-cube']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'single', axes: 'xyz' }),
})

const chunkBytes = 65536
const names = ['x', 'y', 'z'] as const
type Vector = readonly [number, number, number]

const integer = (token: string | undefined) => {
  if (!token || !/^[+-]?\d+$/.test(token) || !Number.isSafeInteger(Number(token)))
    throw invalidInput('Invalid Cube integer')
  return Number(token)
}

const decimal = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eEdD][+-]?\d+)?$/
const numeric = (token: string | undefined) => {
  if (!token || !decimal.test(token)) throw invalidInput('Invalid Cube number')
  const value = Number(token)
  if (Number.isFinite(value)) return value
  const fortran = Number(token.replace(/[dD]/, 'e'))
  if (!Number.isFinite(fortran)) throw invalidInput('Nonfinite Cube number')
  return fortran
}
const vector = (fields: readonly string[], start: number): Vector => [
  numeric(fields[start]),
  numeric(fields[start + 1]),
  numeric(fields[start + 2]),
]
const split = (text: string) => text.trim().split(/\s+/u)

const geometry = (lines: readonly string[]) => {
  const fields = split(lines[2] ?? '')
  if (fields.length !== 4 && fields.length !== 5) throw invalidInput('Invalid Cube origin record')
  const atomCount = integer(fields[0])
  const origin = vector(fields, 1)
  if (fields.length === 5 && integer(fields[4]) !== 1)
    throw unsupportedOperation('Cube requires one scalar per voxel')
  const grid = names.map((id, i) => {
    const row = split(lines[i + 3] ?? '')
    if (row.length !== 4) throw invalidInput('Invalid Cube grid record')
    const count = integer(row[0])
    if (!count) throw invalidInput('Empty Cube grid axis')
    return { id, count, step: vector(row, 1) }
  })
  const negative = grid.every((axis) => axis.count < 0)
  if (!negative && grid.some((axis) => axis.count < 0))
    throw invalidInput('Mixed Cube grid count signs')
  const [a, b, c] = grid.map((axis) => axis.step)
  if (!a || !b || !c) throw invalidInput('Incomplete Cube grid')
  const determinant =
    a[0] * (b[1] * c[2] - b[2] * c[1]) -
    a[1] * (b[0] * c[2] - b[2] * c[0]) +
    a[2] * (b[0] * c[1] - b[1] * c[0])
  if (!Number.isFinite(determinant) || determinant === 0)
    throw invalidInput('Singular Cube lattice')
  return { atomCount, origin, grid, negative }
}

// The standard has Z varying fastest. Some writers declare another loop order
// on the second comment line. It affects storage, not the order of the vectors.
const loopOrder = (comment: string) => {
  if (!/outer\s+loop/i.test(comment)) return [...names]
  const match =
    /outer\s+loop\s*:\s*([xyz])\s*,?\s*middle\s+loop\s*:\s*([xyz])\s*,?\s*inner\s+loop\s*:\s*([xyz])\b/i.exec(
      comment,
    )
  if (!match) throw unsupportedOperation('Unrecognized Cube loop order')
  const order = match.slice(1).map((id) => id.toLowerCase())
  if (new Set(order).size !== 3) throw invalidInput('Repeated Cube loop axis')
  return order
}

const headerLines = (reader: SourceReader) => {
  const scratch = new Uint8Array(8192)
  const decoder = new TextDecoder()
  return async () => {
    let length = 0
    for (;;) {
      const byte = reader.readBufferedByte() ?? (await reader.readByte())
      if (byte === 10) break
      if (length === scratch.length) throw limitExceeded('Cube header line exceeds 8192 bytes')
      scratch[length++] = byte
    }
    return decoder.decode(scratch.subarray(0, length)).replace(/\r$/, '')
  }
}

const whitespace = (code: number) => code === 32 || (code >= 9 && code <= 13)

// Keep only an unfinished token between ASCII windows. Store each value once
// in the canonical byte order consumed by scientific planes.
const samples = async (reader: SourceReader, size: number, count: number, signal?: AbortSignal) => {
  if (2 * count - 1 > size - reader.position) throw truncatedInput('Truncated Cube field')
  const data = new Uint8Array(count * 8)
  const output = new DataView(data.buffer)
  const decoder = new TextDecoder('latin1')
  let partial = ''
  let written = 0
  while (reader.position < size) {
    throwIfAborted(signal)
    const length = Math.min(size - reader.position, chunkBytes - (reader.position % chunkBytes))
    const text = partial + decoder.decode(await reader.read(length))
    partial = ''
    let pos = 0
    while (pos < text.length) {
      while (pos < text.length && whitespace(text.charCodeAt(pos))) pos++
      if (pos === text.length) break
      const start = pos
      while (pos < text.length && !whitespace(text.charCodeAt(pos))) pos++
      if (pos - start > 128) throw limitExceeded('Cube numeric token exceeds 128 bytes')
      if (pos === text.length && reader.position < size) {
        partial = text.slice(start)
        break
      }
      if (written >= count) throw invalidInput('Extra Cube field values')
      output.setFloat64(written * 8, numeric(text.slice(start, pos)))
      written++
    }
  }
  if (written !== count) throw truncatedInput('Truncated Cube field')
  return new MemorySource(data)
}

export const createGaussianCubeReader = (
  options: Readonly<GaussianCubeReaderOptions> = {},
): ScientificReader => {
  const maxInputBytes = options.limits?.maxInputBytes ?? 268435456
  const maxDecodedBytes = options.limits?.maxDecodedBytes ?? 134217728
  const maxAtoms = options.limits?.maxAtoms ?? 65536
  for (const value of [maxInputBytes, maxDecodedBytes, maxAtoms]) {
    if (!Number.isSafeInteger(value) || value < 1)
      throw invalidInput('Cube limits must be positive safe integers')
  }
  const negativeUnit = options.negativeGridUnit ?? 'angstrom'
  if (negativeUnit !== 'angstrom' && negativeUnit !== 'bohr')
    throw invalidInput('Invalid Cube grid unit')
  const descriptor = gaussianCubeReaderDescriptor
  return Object.freeze({
    descriptor,
    async probe(context: Readonly<ScientificOpenContext>) {
      if (!resourceHasHint(context.primary, descriptor.extensions, descriptor.mediaTypes))
        return { confidence: 0 }
      const source = context.primary.source
      const prefix = await source.read(0, Math.min(source.size, 4096), context)
      const lines = new TextDecoder().decode(prefix).split('\n', 7)
      if (lines.length < 7) return { confidence: 0 }
      try {
        geometry(lines)
        return { confidence: 0.95 }
      } catch (error) {
        if (!(error instanceof ImageError)) throw error
        return { confidence: 0 }
      }
    },
    async open(context: Readonly<ScientificOpenContext>) {
      const { primary, signal } = context
      throwIfAborted(signal)
      const source = bindImageSourceSignal(primary.source, signal)
      if (source.size > maxInputBytes) throw limitExceeded('Cube exceeds maxInputBytes')
      const reader = new SourceReader(source, 0, chunkBytes)
      const line = headerLines(reader)
      const lines = []
      for (let i = 0; i < 6; i++) lines.push(await line())
      const { origin, atomCount, grid, negative } = geometry(lines)
      const order = loopOrder(lines[1] ?? '')
      const unit = negative ? negativeUnit : 'bohr'
      if (Math.abs(atomCount) > maxAtoms) throw limitExceeded('Cube exceeds maxAtoms')
      const strides = new Map<string, number>()
      let count = 1
      for (const id of order.toReversed()) {
        const axis = grid.find((a) => a.id === id)
        if (!axis) throw invalidInput('Invalid Cube axis order')
        strides.set(id, count)
        count *= Math.abs(axis.count)
        if (count > Math.floor(maxDecodedBytes / 8))
          throw limitExceeded('Cube exceeds maxDecodedBytes')
      }
      const atoms = []
      for (let i = 0; i < Math.abs(atomCount); i++) {
        const row = split(await line())
        if (row.length !== 5) throw invalidInput('Invalid Cube atom record')
        const atomicNumber = integer(row[0])
        if (atomicNumber < 0) throw invalidInput('Invalid Cube atomic number')
        atoms.push({ atomicNumber, charge: numeric(row[1]), position: vector(row, 2) })
      }
      let orbitalId: number | undefined
      if (atomCount < 0) {
        const row = split(await line())
        if (integer(row[0]) !== 1)
          throw unsupportedOperation('Multi-orbital Cube data is unsupported')
        if (row.length !== 2) throw invalidInput('Invalid Cube orbital record')
        orbitalId = integer(row[1])
      }
      const values = await samples(reader, source.size, count, signal)
      const aligned = grid.every((axis, i) => axis.step.every((v, j) => i === j || v === 0))
      const axes = grid.map(
        ({ id, count, step }, i): ScientificAxisDescriptor => ({
          id,
          kind: 'space',
          unit,
          length: Math.abs(count),
          coordinates: aligned
            ? { type: 'linear', origin: origin[i] ?? 0, step: step[i] ?? 0 }
            : { type: 'linear', origin: 0, step: Math.hypot(...step) },
          calibration: {
            kind: aligned ? 'embedded' : 'derived',
            resourceId: primary.id,
            locator: `cube:grid[${i}]`,
            ...(!aligned
              ? {
                  note: 'Distance along a grid vector from the first sample. Use the origin and all three vectors for Cartesian positions.',
                }
              : {}),
          },
        }),
      )
      const metadata: ScientificMetadataObject = {
        gaussianCube: {
          comments: lines.slice(0, 2),
          origin,
          gridVectors: grid.map((axis) => axis.step),
          lengthUnit: unit,
          gridCounts: grid.map((axis) => axis.count),
          loopOrder: order,
          atoms,
          ...(orbitalId === undefined ? {} : { orbitalId }),
        },
      }
      const dataset = createContiguousArrayDataset({
        source: values,
        dataOffset: 0,
        sourceSampleType: 'float64',
        sourceLittleEndian: false,
        axes,
        axisStrides: names.map((id) => strides.get(id) ?? 0),
        planePairs: [
          ['x', 'y'],
          ['y', 'x'],
          ['x', 'z'],
          ['z', 'x'],
          ['y', 'z'],
          ['z', 'y'],
        ],
        components: [{ id: 'value', kind: 'scalar' }],
        metadata,
        limits: { maxRegionBytes: maxDecodedBytes, maxReadOperations: 1048576, rowsPerBlock: 32 },
      })
      return singleDatasetDocument({
        context,
        reader: descriptor,
        metadata,
        dataset,
        datasetId: 'field',
        datasetName: lines[0]?.trim() || 'Scalar field',
      })
    },
  })
}

export const gaussianCubeReader = createGaussianCubeReader()
