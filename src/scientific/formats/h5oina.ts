import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import type { ScientificAxisDescriptor } from '../dataset.ts'
import type { Hdf5File } from './hdf5-file.ts'
import { hdf5SampleType } from './hdf5-raster.ts'

const header = '/1/EBSD/Header/'
export const oxfordData = '/1/EBSD/Data/'

const scalar = async (file: Hdf5File, path: string, options: AbortOptions) => {
  const obj = await file.get(path, options)
  if (obj?.kind !== 'dataset' || obj.metadata.dataspace.elementCount !== 1)
    throw invalidInput(`Expected one H5OINA value at ${path}`)
  const { datatype, dataspace } = obj.metadata
  if (datatype.kind === 'fixed-string' || datatype.kind === 'variable-string')
    return file.readScalarString(path, { ...options, maxStringBytes: 1024 })
  if ((datatype.kind !== 'integer' && datatype.kind !== 'float') || datatype.byteLength !== 4)
    throw unsupportedOperation(`Expected a 32-bit H5OINA value at ${path}`)
  const sampleType = hdf5SampleType(datatype)
  const selection = { start: dataspace.dimensions.map(() => 0), shape: dataspace.dimensions }
  for await (const { data } of file.readDataset(path, selection, options)) {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
    const little = datatype.byteOrder === 'little-endian'
    if (sampleType === 'float32') return view.getFloat32(0, little)
    if (sampleType === 'uint32') return view.getUint32(0, little)
    return view.getInt32(0, little)
  }
  throw invalidInput(`Missing H5OINA field ${path}`)
}

export const oxfordSize = async (file: Hdf5File, name: string, options: AbortOptions) => {
  const size = await scalar(file, header + name, options)
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1)
    throw invalidInput(`Invalid H5OINA ${name}`)
  return size
}

const positions = async (file: Hdf5File, name: string, size: number, options: AbortOptions) => {
  const path = oxfordData + name
  const obj = await file.get(path, options)
  if (obj?.kind !== 'dataset') throw unsupportedOperation('H5OINA requires X and Y map positions')
  const { datatype, dataspace } = obj.metadata
  if (
    datatype.kind !== 'float' ||
    datatype.byteLength !== 4 ||
    dataspace.rank > 2 ||
    dataspace.dimensions[0] !== size ||
    dataspace.elementCount !== size
  )
    throw invalidInput(`Invalid H5OINA ${name} positions`)
  const little = datatype.byteOrder === 'little-endian'
  return async (offset: number, length: number, output: Float32Array) => {
    const selection =
      dataspace.rank === 1
        ? { start: [offset], shape: [length] }
        : { start: [offset, 0], shape: [length, 1] }
    for await (const { start, data } of file.readDataset(path, selection, options)) {
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
      let pos = (start[0] ?? 0) - offset
      for (let i = 0; i < data.length; i += 4) output[pos++] = view.getFloat32(i, little)
    }
  }
}

export const readOxfordGrid = async (file: Hdf5File, resourceId: string, options: AbortOptions) => {
  const manufacturer = await scalar(file, '/Manufacturer', options)
  const version = await scalar(file, '/Format Version', options)
  if (
    manufacturer !== 'Oxford Instruments' ||
    typeof version !== 'string' ||
    !/^[5-8]\.0$/.test(version)
  )
    throw unsupportedOperation('Expected Oxford Instruments H5OINA version 5.0 to 8.0')
  const index = await scalar(file, '/Index', options)
  if (index !== 1 && index !== '1')
    throw unsupportedOperation('H5OINA requires a single acquisition at /1')
  const axis = async (name: 'X' | 'Y') => {
    const length = await oxfordSize(file, `${name} Cells`, options)
    const key = `${header}${name} Step`
    const step = await scalar(file, key, options)
    if (typeof step !== 'number' || !Number.isFinite(step) || step <= 0)
      throw invalidInput(`Invalid H5OINA ${name} Step`)
    return {
      id: name.toLowerCase(),
      kind: 'space',
      length,
      unit: 'µm',
      coordinates: { type: 'linear', origin: 0, step },
      calibration: { kind: 'embedded', resourceId, locator: key },
    } satisfies ScientificAxisDescriptor
  }
  const x = await axis('X')
  const y = await axis('Y')
  const size = x.length * y.length
  if (size > 16_777_216) throw limitExceeded('H5OINA map exceeds 16777216 positions')
  const readX = await positions(file, 'X', size, options)
  const readY = await positions(file, 'Y', size, options)
  const xs = new Float32Array(Math.min(size, 16384))
  const ys = new Float32Array(xs.length)
  // Oxford supplies positions in micrometres relative to the top left. Most
  // acquisitions are already in raster order and require no resident index.
  let lookup: Uint32Array | undefined
  for (let offset = 0; offset < size; offset += xs.length) {
    throwIfAborted(options.signal)
    const length = Math.min(xs.length, size - offset)
    await readX(offset, length, xs)
    await readY(offset, length, ys)
    for (let i = 0; i < length; i++) {
      const col = (xs[i] ?? NaN) / x.coordinates.step
      const row = (ys[i] ?? NaN) / y.coordinates.step
      const ix = Math.round(col)
      const iy = Math.round(row)
      if (
        !Number.isFinite(col) ||
        !Number.isFinite(row) ||
        Math.abs(col - ix) > 0.01 ||
        Math.abs(row - iy) > 0.01 ||
        ix < 0 ||
        ix >= x.length ||
        iy < 0 ||
        iy >= y.length
      )
        throw invalidInput('H5OINA position falls outside the rectangular scan grid')
      const cell = iy * x.length + ix
      const record = offset + i
      if (!lookup) {
        if (cell === record) continue
        lookup = new Uint32Array(size)
        for (let n = 0; n < record; n++) lookup[n] = n + 1
      }
      if (lookup[cell]) throw invalidInput('H5OINA repeats a map position')
      lookup[cell] = record + 1
    }
  }
  return { version, manufacturer, x, y, size, lookup }
}

// Expose the flattened EBSD point dimension as Y/X without copying the stored
// patterns. Batch contiguous records in each requested scan row.
export const oxfordStorage = (
  file: Hdf5File,
  grid: Awaited<ReturnType<typeof readOxfordGrid>>,
  rank: number,
): Pick<Hdf5File, 'readDataset'> => ({
  async *readDataset(path, { start, shape }, options) {
    const [y = 0, x = 0] = start
    const [height = 0, width = 0] = shape
    const column = rank === 2 && shape.length === 2
    const tailStart = column ? [0] : start.slice(2)
    const tailShape = column ? [1] : shape.slice(2)
    let reads = 0
    for (let row = y; row < y + height; row++) {
      for (let col = x; col < x + width; ) {
        if (++reads > 65536) throw limitExceeded('H5OINA selection exceeds 65536 record runs')
        const cell = row * grid.x.length + col
        const record = grid.lookup ? (grid.lookup[cell] ?? 0) - 1 : cell
        let count = x + width - col
        if (grid.lookup) {
          count = 1
          while (col + count < x + width && grid.lookup[cell + count] === record + count + 1)
            count++
        }
        const selection = { start: [record, ...tailStart], shape: [count, ...tailShape] }
        for await (const block of file.readDataset(path, selection, options)) {
          const first = col + (block.start[0] ?? 0) - record
          const length = block.shape[0] ?? 0
          yield {
            start: column ? [row, first] : [row, first, ...block.start.slice(1)],
            shape: column ? [1, length] : [1, length, ...block.shape.slice(1)],
            data: block.data,
          }
        }
        col += count
      }
    }
  },
})
