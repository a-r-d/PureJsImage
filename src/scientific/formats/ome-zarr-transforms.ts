import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { halfFloat } from '../../float16.ts'
import { rasterSampleBytes } from '../../raster.ts'
import { normalizeScientificMetadataObject } from '../dataset.ts'
import { normalizeScientificRelativeName } from '../reader.ts'
import type { ZarrStore } from './zarr.ts'
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export const requiredString = (value: unknown, label: string): string => {
  if (typeof value !== 'string' || value.length === 0) {
    throw invalidInput(`${label} must be a non-empty string`)
  }
  return value
}

export const finiteNumber = (value: unknown, label: string): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw invalidInput(`${label} must be a finite number`)
  }
  return value
}

export const trimTrailingSlashes = (value: string): string => value.replace(/\/+$/u, '')

export const joinZarrPath = (base: string, child: string): string => {
  const relative = normalizeScientificRelativeName(trimTrailingSlashes(child))
  return base.length === 0 ? relative : normalizeScientificRelativeName(`${base}/${relative}`)
}

const transformSample = (bytes: Uint8Array, offset: number, type: string): number => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (type === 'uint8') return view.getUint8(offset)
  if (type === 'int8') return view.getInt8(offset)
  if (type === 'uint16') return view.getUint16(offset)
  if (type === 'int16') return view.getInt16(offset)
  if (type === 'uint32') return view.getUint32(offset)
  if (type === 'int32') return view.getInt32(offset)
  if (type === 'float16') return halfFloat(view.getUint16(offset))
  if (type === 'float32') return view.getFloat32(offset)
  if (type === 'float64') return view.getFloat64(offset)
  if (type === 'uint64') {
    const value = view.getBigUint64(offset)
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw invalidInput('OME-Zarr transform value cannot be represented exactly as a number')
    }
    return Number(value)
  }
  if (type === 'int64') {
    const value = view.getBigInt64(offset)
    if (value < BigInt(Number.MIN_SAFE_INTEGER) || value > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw invalidInput('OME-Zarr transform value cannot be represented exactly as a number')
    }
    return Number(value)
  }
  throw invalidInput(`OME-Zarr transform array data type ${type} is unsupported`)
}

export const resolveTransformValues = async (
  value: Readonly<Record<string, unknown>>,
  field: 'scale' | 'translation' | 'affine' | 'rotation',
  rank: number,
  store: ZarrStore,
  basePath: string,
  signal: AbortSignal | undefined,
): Promise<{ readonly values: readonly number[]; readonly parameterPath?: string }> => {
  const columns = field === 'rotation' ? rank : field === 'affine' ? rank + 1 : undefined
  const shape = columns === undefined ? [rank] : [rank, columns]
  const inline = value[field]
  const rawPath = value.path
  if ((inline === undefined) === (rawPath === undefined)) {
    throw invalidInput(
      `OME-Zarr ${field} transformation must contain exactly one of ${field} or path`,
    )
  }
  if (inline !== undefined) {
    if (!Array.isArray(inline) || inline.length !== rank) {
      throw invalidInput(`OME-Zarr ${field} transformation rank is invalid`)
    }
    return {
      values: Object.freeze(
        inline.flatMap((entry: unknown) => {
          if (columns === undefined)
            return finiteNumber(entry, `OME-Zarr ${field} transformation value`)
          if (!Array.isArray(entry) || entry.length !== columns)
            throw invalidInput(`OME-Zarr ${field} matrix must have ${columns} columns`)
          return entry.map((value) => finiteNumber(value, `OME-Zarr ${field} matrix value`))
        }),
      ),
    }
  }
  const parameterPath = joinZarrPath(
    basePath,
    requiredString(rawPath, `OME-Zarr ${field} transformation path`),
  )
  const array = await store.openArray(parameterPath, signal)
  if (array.shape.length !== shape.length || shape.some((n, i) => array.shape[i] !== n)) {
    throw invalidInput(
      `OME-Zarr ${field} transform array ${parameterPath} must have shape [${shape}]`,
    )
  }
  const bytes = await store.readRegion(
    array,
    shape.map(() => 0),
    shape,
    signal,
  )
  const sampleBytes = rasterSampleBytes(array.dataType)
  const values = Array.from({ length: rank * (columns ?? 1) }, (_unused, index) => {
    const number = transformSample(bytes, index * sampleBytes, array.dataType)
    if (!Number.isFinite(number)) {
      throw invalidInput(`OME-Zarr ${field} transform array contains a non-finite value`)
    }
    return number
  })
  return { values: Object.freeze(values), parameterPath }
}

export interface CoordinateGroup {
  readonly path: string
  readonly systems: ReadonlyMap<string, number>
  readonly source: Readonly<Record<string, unknown>>
  readonly intrinsic?: string
}

const endpoint = (value: unknown) => {
  if (!isRecord(value)) throw invalidInput('OME-Zarr named transform requires input and output')
  const name = requiredString(value.name, 'OME-Zarr coordinate system reference')
  const path =
    value.path === undefined || value.path === null
      ? undefined
      : joinZarrPath('', requiredString(value.path, 'OME-Zarr coordinate system path'))
  return path === undefined ? { name } : { name, path }
}

const edges = (source: Readonly<Record<string, unknown>>, required: boolean) => {
  const entries = source.coordinateTransformations
  if (entries === undefined && !required) return []
  if (!Array.isArray(entries) || entries.length === 0)
    throw invalidInput('OME-Zarr coordinateTransformations must be a non-empty array')
  if (entries.length > 1024) throw limitExceeded('OME-Zarr exceeds 1024 coordinate transformations')
  const names = new Set<string>()
  return entries.map((entry: unknown) => {
    if (!isRecord(entry)) throw invalidInput('Invalid OME-Zarr coordinate transformation')
    if (entry.name !== undefined) {
      const name = requiredString(entry.name, 'OME-Zarr transformation name')
      if (names.has(name)) throw invalidInput('Duplicate OME-Zarr transformation name')
      names.add(name)
    }
    return { entry, input: endpoint(entry.input), output: endpoint(entry.output) }
  })
}

export const sceneImages = (scene: Readonly<Record<string, unknown>>, maxDatasets: number) => {
  const paths = new Set<string>()
  for (const { input, output } of edges(scene, true)) {
    if (input.path) paths.add(input.path)
    if (output.path) paths.add(output.path)
  }
  if (!paths.size) throw invalidInput('OME-Zarr scene must reference image groups')
  if (paths.size > maxDatasets) throw limitExceeded(`OME-Zarr dataset count exceeds ${maxDatasets}`)
  return paths
}

// Matrices operate on column vectors in the declared axis order. The last column
// is translation. Omit the implicit final homogeneous row [0, ..., 1].
type Matrix = number[][]
const identity = (rank: number): Matrix =>
  Array.from({ length: rank }, (_, i) =>
    Array.from({ length: rank + 1 }, (_, j) => Number(i === j)),
  )
const compose = (after: Matrix, before: Matrix): Matrix =>
  after.map((row) =>
    row.map((_, j) => {
      let sum = j === before.length ? (row[j] ?? 0) : 0
      for (let k = 0; k < before.length; k++) sum += (row[k] ?? 0) * (before[k]?.[j] ?? 0)
      return finiteNumber(sum, 'OME-Zarr composed transformation')
    }),
  )

// Rank is limited to five. Check orthonormality and exclude reflections.
const determinant = (rows: Matrix): number => {
  const first = rows[0]
  if (!first) return 1
  return first.reduce(
    (sum, x, i) =>
      sum +
      (i % 2 === 0 ? 1 : -1) *
        x *
        determinant(rows.slice(1).map((row) => row.filter((_, j) => j !== i))),
    0,
  )
}

const checkRotation = (rows: Matrix) => {
  for (const [i, a] of rows.entries())
    for (const [j, b] of rows.entries()) {
      const dot = a.reduce((sum, x, k) => sum + x * (b[k] ?? 0), 0)
      if (Math.abs(dot - Number(i === j)) > 1e-6)
        throw invalidInput('OME-Zarr rotation must be orthonormal')
    }
  if (Math.abs(determinant(rows) - 1) > 1e-6)
    throw invalidInput('OME-Zarr rotation determinant must be one')
}

const transformationMatrix = async (
  entry: Readonly<Record<string, unknown>>,
  rank: number,
  store: ZarrStore,
  basePath: string,
  paths: Set<string>,
  signal: AbortSignal | undefined,
  depth = 0,
): Promise<Matrix> => {
  const type = requiredString(entry.type, 'OME-Zarr transformation type')
  if (type === 'sequence') {
    if (depth >= 8)
      throw limitExceeded('OME-Zarr transformation sequence exceeds eight nesting levels')
    const steps = entry.transformations
    if (!Array.isArray(steps) || !steps.length)
      throw invalidInput('OME-Zarr transformation sequence is empty')
    let current = identity(rank)
    for (const step of steps) {
      if (!isRecord(step)) throw invalidInput('Invalid OME-Zarr transformation sequence step')
      const next = await transformationMatrix(step, rank, store, basePath, paths, signal, depth + 1)
      current = compose(next, current)
    }
    return current
  }
  if (type === 'identity') return identity(rank)
  if (type === 'mapAxis') {
    const order = entry.mapAxis
    if (
      !Array.isArray(order) ||
      order.length !== rank ||
      new Set(order).size !== rank ||
      order.some((i) => !Number.isSafeInteger(i) || i < 0 || i >= rank)
    )
      throw invalidInput('Invalid OME-Zarr mapAxis permutation')
    return order.map((i) => Array.from({ length: rank + 1 }, (_, j) => Number(i === j)))
  }
  if (type !== 'scale' && type !== 'translation' && type !== 'affine' && type !== 'rotation')
    throw unsupportedOperation(`OME-Zarr transformation ${type} is unsupported`)
  const { values, parameterPath } = await resolveTransformValues(
    entry,
    type,
    rank,
    store,
    basePath,
    signal,
  )
  if (parameterPath !== undefined) paths.add(parameterPath)
  if (type === 'affine' || type === 'rotation') {
    const width = type === 'rotation' ? rank : rank + 1
    const rows = Array.from({ length: rank }, (_, i) => values.slice(i * width, (i + 1) * width))
    if (type === 'rotation') {
      checkRotation(rows)
      for (const row of rows) row.push(0)
    }
    return rows
  }
  const matrix = identity(rank)
  for (const [index, row] of matrix.entries())
    row[type === 'translation' ? rank : index] = values[index] ?? 0
  return matrix
}

const labelTransform = (entry: Readonly<Record<string, unknown>>) => {
  if (entry.type === 'identity' || entry.type === 'scale' || entry.type === 'translation')
    return true
  const steps = entry.transformations
  return (
    entry.type === 'sequence' &&
    Array.isArray(steps) &&
    steps.length === 2 &&
    isRecord(steps[0]) &&
    steps[0].type === 'scale' &&
    isRecord(steps[1]) &&
    steps[1].type === 'translation'
  )
}

export const coordinateGraph = async (
  group: CoordinateGroup,
  children: ReadonlyMap<string, CoordinateGroup>,
  store: ZarrStore,
  signal: AbortSignal | undefined,
) => {
  const { path, systems, source, intrinsic } = group
  const parameters = new Set<string>()
  const transformations = []
  // The child systems have their own connected graph. Count each child as
  // one node when checking the enclosing scene for disconnected components.
  const neighbors = new Map<string, Set<string>>()
  for (const name of systems.keys()) neighbors.set(`local:${name}`, new Set())
  const node = ({ name, path: relative }: ReturnType<typeof endpoint>) => {
    if (relative === undefined) {
      const rank = systems.get(name)
      if (rank === undefined) throw invalidInput(`Unknown OME-Zarr coordinate system ${name}`)
      return { id: `local:${name}`, rank }
    }
    const child = children.get(joinZarrPath(path, relative))
    const rank = child?.systems.get(name)
    if (rank === undefined)
      throw invalidInput(`Unknown OME-Zarr coordinate system ${relative}#${name}`)
    if (intrinsic !== undefined && (!relative.startsWith('labels/') || child?.intrinsic !== name))
      throw invalidInput('OME-Zarr multiscales may reference only intrinsic child label systems')
    const id = `child:${relative}`
    if (!neighbors.has(id)) neighbors.set(id, new Set())
    return { id, rank }
  }
  for (const { entry, input, output } of edges(source, intrinsic === undefined)) {
    const from = node(input)
    const to = node(output)
    if (intrinsic !== undefined) {
      const local = `local:${intrinsic}`
      if ((from.id === local) === (to.id === local))
        throw invalidInput(
          'OME-Zarr transform must connect the intrinsic system to one other system',
        )
      if ((input.path || output.path) && !labelTransform(entry))
        throw unsupportedOperation('Unsupported OME-Zarr label transform')
    }
    if (from.rank !== to.rank)
      throw unsupportedOperation('OME-Zarr named transforms require equal ranks')
    neighbors.get(from.id)?.add(to.id)
    neighbors.get(to.id)?.add(from.id)
    const matrix = await transformationMatrix(entry, from.rank, store, path, parameters, signal)
    transformations.push({ ...entry, input, output, matrix })
  }
  const first = neighbors.keys().next().value
  const connected = new Set<string>()
  if (first !== undefined) connected.add(first)
  for (const id of connected)
    for (const neighbor of neighbors.get(id) ?? []) connected.add(neighbor)
  if (connected.size !== neighbors.size)
    throw invalidInput('Disconnected OME-Zarr coordinate systems')
  return {
    metadata: normalizeScientificMetadataObject({
      ...(intrinsic === undefined ? {} : { intrinsic }),
      coordinateSystems: source.coordinateSystems ?? [],
      coordinateTransformations: transformations,
    }),
    parameters,
  }
}
