import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded } from '../../errors.ts'
import { readExactly } from '../../source.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificAxisDescriptor,
  type ScientificDataset,
} from '../dataset.ts'
import {
  cellVolume,
  type FieldBasis,
  type FieldVector,
  fieldNumber,
} from '../formats/field-grid.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { singleDatasetDocument } from './shared.ts'

export const dsn6ReaderDescriptor = Object.freeze({
  id: 'purejsimage/dsn6',
  version: '1.0.0',
  format: 'DSN6 / BRIX',
  extensions: Object.freeze(['dsn6', 'brix', 'omap']),
  mediaTypes: Object.freeze(['application/x-dsn6', 'application/x-brix']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'single', axes: 'xyz' }),
})

const brix = (b: Uint8Array) => b[0] === 58 && b[1] === 45 && b[2] === 41
const matchesHeader = (b: Uint8Array) =>
  b.length >= 38 && (brix(b) || (b[36] === 0 && b[37] === 100) || (b[36] === 100 && b[37] === 0))

const readHeader = (bytes: Uint8Array) => {
  if (!matchesHeader(bytes)) throw invalidInput('Invalid DSN6 or BRIX signature')
  if (brix(bytes)) {
    const tokens = new TextDecoder()
      .decode(bytes)
      .replaceAll('\0', ' ')
      .trim()
      .toLowerCase()
      .split(/\s+/u)
    if (
      tokens[0] !== ':-)' ||
      tokens[1] !== 'origin' ||
      tokens[5] !== 'extent' ||
      tokens[9] !== 'grid' ||
      tokens[13] !== 'cell' ||
      tokens[20] !== 'prod' ||
      tokens[22] !== 'plus' ||
      (tokens.length !== 24 && (tokens.length !== 26 || tokens[24] !== 'sigma'))
    )
      throw invalidInput('Invalid BRIX header')
    const triple = (i: number): FieldVector => [
      fieldNumber(tokens[i]),
      fieldNumber(tokens[i + 1]),
      fieldNumber(tokens[i + 2]),
    ]
    return {
      variant: 'BRIX',
      swapped: false,
      start: triple(2),
      extent: triple(6),
      grid: triple(10),
      cell: triple(14),
      angles: triple(17),
      prod: fieldNumber(tokens[21]),
      plus: fieldNumber(tokens[23]),
      ...(tokens[25] ? { sigma: fieldNumber(tokens[25]) } : {}),
    }
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const little = bytes[36] === 100
  const word = (i: number) => view.getInt16(i * 2, little)
  const triple = (i: number, scale = 1): FieldVector => [
    word(i) / scale,
    word(i + 1) / scale,
    word(i + 2) / scale,
  ]
  return {
    variant: 'DSN6',
    swapped: !little,
    start: triple(0),
    extent: triple(3),
    grid: triple(6),
    cell: triple(9, word(17)),
    angles: triple(12, word(17)),
    prod: word(15) / word(18),
    plus: word(16),
  }
}

const geometry = (header: ReturnType<typeof readHeader>, size: number) => {
  const { start, extent, grid, cell, angles, prod, plus } = header
  if (
    !start.every(Number.isSafeInteger) ||
    ![...extent, ...grid].every((v) => Number.isSafeInteger(v) && v > 0)
  )
    throw invalidInput('Invalid DSN6 or BRIX grid')
  const [nx, ny, nz] = extent.map((n) => Math.ceil(n / 8))
  if (
    !nx ||
    !ny ||
    !nz ||
    !Number.isSafeInteger(nx * ny * nz * 512) ||
    (1 + nx * ny * nz) * 512 !== size
  )
    throw invalidInput('DSN6 or BRIX block count disagrees with source size')
  if (!Number.isSafeInteger(plus) || !(prod > 0) || !Number.isFinite((Math.abs(plus) + 255) / prod))
    throw invalidInput('Invalid DSN6 or BRIX scaling')
  if (cell.some((v) => !Number.isFinite(v) || v <= 0) || angles.some((v) => !(v > 0 && v < 180)))
    throw invalidInput('Invalid DSN6 or BRIX unit cell')
  const cos = (degrees: number) => (degrees === 90 ? 0 : Math.cos((degrees * Math.PI) / 180))
  const [alpha, beta, gamma] = angles
  const ax = cell[0] / grid[0],
    by = cell[1] / grid[1],
    cz = cell[2] / grid[2]
  const bx = cos(gamma),
    sy = Math.sin((gamma * Math.PI) / 180)
  const cx = cos(beta),
    cy = (cos(alpha) - bx * cx) / sy
  const gridVectors: FieldBasis = [
    [ax, 0, 0],
    [by * bx, by * sy, 0],
    [cz * cx, cz * cy, cz * Math.sqrt(1 - cx * cx - cy * cy)],
  ]
  cellVolume(gridVectors)
  const origin = [0, 1, 2].map((i) =>
    gridVectors.reduce((v, vector, j) => v + (vector[i] ?? 0) * (start[j] ?? 0), 0),
  )
  const aligned = angles.every((v) => v === 90)
  return { nx, ny, gridVectors, origin, aligned }
}

export const dsn6Reader: ScientificReader = Object.freeze({
  descriptor: dsn6ReaderDescriptor,
  matchesHeader,
  async probe(context: Readonly<ScientificOpenContext>) {
    throwIfAborted(context.signal)
    const source = context.primary.source
    if (source.size < 1024 || source.size % 512) return { confidence: 0 }
    const bytes = await readExactly(source, 0, 512, context)
    if (!matchesHeader(bytes)) return { confidence: 0 }
    try {
      geometry(readHeader(bytes), source.size)
    } catch {
      return { confidence: 0 }
    }
    return { confidence: 1 }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    throwIfAborted(context.signal)
    const { source, id: resourceId } = context.primary
    const header = readHeader(await readExactly(source, 0, 512, context))
    const { nx, ny, gridVectors, origin, aligned } = geometry(header, source.size)
    const axes = ['x', 'y', 'z'].map((id, i): ScientificAxisDescriptor => {
      const vector = gridVectors[i]
      if (!vector) throw invalidInput('Missing map vector')
      return {
        id,
        kind: 'space',
        length: header.extent[i] ?? 0,
        unit: 'Å',
        coordinates: {
          type: 'linear',
          origin: aligned ? (origin[i] ?? 0) : 0,
          step: Math.hypot(...vector),
        },
        calibration: {
          kind: 'derived',
          resourceId,
          locator: `${header.variant}:gridVectors[${i}]`,
          ...(!aligned
            ? {
                note: 'Distance from the first sample along this vector. Use the origin and grid vectors for Cartesian placement.',
              }
            : {}),
        },
      }
    })
    const metadata = { dsn6: { ...header, origin, gridVectors, lengthUnit: 'Å' } }
    const descriptor = normalizeScientificDatasetDescriptor({
      schemaVersion: 1,
      axes,
      metadata,
      sampleType: 'float64',
      components: [{ id: 'density', kind: 'scalar' }],
      capabilities: {
        regionReads: true,
        resolutionLevels: false,
        planeReads: {
          kind: 'ordered-axis-pairs',
          pairs: [
            ['x', 'y'],
            ['y', 'x'],
            ['x', 'z'],
            ['z', 'x'],
            ['y', 'z'],
            ['z', 'y'],
          ],
        },
      },
    })
    const format = Object.freeze({ sampleType: 'float64' as const, channels: 1, planar: false })
    const density = Float64Array.from({ length: 256 }, (_, i) => (i - header.plus) / header.prod)
    const swap = header.swapped ? 1 : 0
    const stride = (id: string) =>
      id === 'x'
        ? { block: 1, sample: 1 }
        : id === 'y'
          ? { block: nx, sample: 8 }
          : { block: nx * ny, sample: 64 }
    const dataset: ScientificDataset = {
      descriptor,
      async *readPlane(request) {
        const selected = normalizeScientificPlaneReadRequest(descriptor, request)
        const { x, y, width, height, displayAxes, signal } = selected
        throwIfAborted(signal)
        if (width * height > 8 * 1024 * 1024)
          throw limitExceeded('DSN6 or BRIX region exceeds 64 MiB')
        const fixed = selected.fixedIndices[0]
        if (!fixed) throw invalidInput('Missing map section')
        const h = stride(displayAxes[0]),
          v = stride(displayAxes[1]),
          f = stride(fixed.axisId)
        const sectionBlock = Math.floor(fixed.index / 8) * f.block
        const sectionSample = (fixed.index % 8) * f.sample
        // Each 8³ block is X-fastest internally. Clip the outer blocks at
        // the requested bounds, never exposing cell padding as real data.
        for (let row = y; row < y + height; ) {
          const rows = Math.min(y + height - row, 8 - (row % 8))
          const data = new Uint8Array(width * rows * 8)
          const view = new DataView(data.buffer)
          const block = sectionBlock + Math.floor(row / 8) * v.block
          const sample = sectionSample + (row % 8) * v.sample
          for (let col = x; col < x + width; ) {
            throwIfAborted(signal)
            const columns = Math.min(x + width - col, 8 - (col % 8))
            const offset = (1 + block + Math.floor(col / 8) * h.block) * 512
            const raw = await readExactly(source, offset, 512, selected)
            const first = sample + (col % 8) * h.sample
            for (let i = 0; i < rows; i++) {
              let src = first + i * v.sample
              let dst = (i * width + col - x) * 8
              for (let j = 0; j < columns; j++) {
                // Big-endian DSN6 stores each byte pair as a swapped word.
                view.setFloat64(dst, density[raw[src ^ swap] ?? 0] ?? 0)
                src += h.sample
                dst += 8
              }
            }
            col += columns
          }
          yield { x, y: row, width, height: rows, stride: width * 8, format, data }
          row += rows
        }
      },
    }
    return singleDatasetDocument({
      context,
      reader: dsn6ReaderDescriptor,
      dataset,
      datasetId: 'field',
      datasetName: 'Electron density',
      metadata,
    })
  },
})
