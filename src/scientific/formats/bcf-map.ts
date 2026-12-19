import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { type XmlElement, xmlChild } from '../../xml.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  normalizeScientificSeriesReadRequest,
  type ScientificAxisDescriptor,
  type ScientificDataset,
  type ScientificPlaneReadRequest,
  type ScientificSeriesReadRequest,
} from '../dataset.ts'
import { packedSpectra } from '../spectra-source.ts'

// A pixel can contain a packed event list, runs of counts, or both. During
// indexing, validate each record once and count photons without expanding the
// spectrum. Subsequent reads keep only the requested bins.
const unpack = (view: DataView, record: number, first: number, bins: Uint32Array) => {
  const channels = view.getUint16(record + 4, true)
  const runChannels = view.getUint16(record + 6, true)
  const mode = view.getUint16(record + 12, true)
  const events = view.getUint16(record + 16, true)
  const bytes = view.getUint32(record + 18, true)
  let pos = record + 22
  const end = pos + bytes
  let total = events
  if (mode === 1) {
    // MSB-first 12-bit channel IDs in little-endian 16-bit words.
    if (runChannels !== 0 || bytes !== 2 * Math.ceil((12 * events) / 16))
      throw invalidInput('Invalid BCF packed event size')
    for (let i = 0; i < events; i++) {
      const offset = (12 * i) >>> 3
      const pair =
        (view.getUint8(pos + (offset ^ 1)) << 8) | view.getUint8(pos + ((offset + 1) ^ 1))
      const channel = i % 2 === 0 ? pair >>> 4 : pair & 4095
      if (channel >= channels) throw invalidInput('Invalid BCF event channel')
      const index = channel - first
      if (index >= 0 && index < bins.length) bins[index] = (bins[index] ?? 0) + 1
    }
    return total
  }

  // A run has a width code and channel count. Zero skips empty channels.
  // Otherwise its base takes code bytes and each delta takes half as many.
  // The final uint32 gives the trailing event list size, including when empty.
  const stop = end - 4
  let channel = 0
  while (pos < stop) {
    if (pos + 2 > stop) throw invalidInput('Truncated BCF count run')
    const code = view.getUint8(pos)
    const length = view.getUint8(pos + 1)
    pos += 2
    if (!length || channel + length > runChannels)
      throw invalidInput('Invalid BCF channel run length')
    if (code === 0) {
      channel += length
      continue
    }
    if (code !== 1 && code !== 2 && code !== 4)
      throw unsupportedOperation('Unsupported BCF count width')
    const size = Math.ceil((length * code) / 2)
    if (pos + code + size > stop) throw invalidInput('Truncated BCF counts')
    const base =
      code === 1
        ? view.getUint8(pos)
        : code === 2
          ? view.getUint16(pos, true)
          : view.getUint32(pos, true)
    pos += code
    if (!bins.length || (first < channel + length && first + bins.length > channel)) {
      for (let i = 0; i < length; i++) {
        const delta =
          code === 1
            ? (view.getUint8(pos + (i >>> 1)) >>> ((i & 1) * 4)) & 15
            : code === 2
              ? view.getUint8(pos + i)
              : view.getUint16(pos + 2 * i, true)
        const value = base + delta
        if (value + events > 0xffffffff)
          throw unsupportedOperation('BCF pixel counts may exceed uint32')
        total += value
        const index = channel + i - first
        if (index >= 0 && index < bins.length) bins[index] = value
      }
    }
    channel += length
    pos += size
  }
  if (channel !== runChannels || pos !== stop) throw invalidInput('Inconsistent BCF run dimensions')
  if (view.getUint32(stop, true) !== 2 * events) throw invalidInput('Inconsistent BCF event size')
  if (events) {
    for (let i = 0; i < events; i++) {
      const id = view.getUint16(end + i * 2, true)
      if (id >= channels) throw invalidInput('Invalid BCF event channel')
      const index = id - first
      if (index >= 0 && index < bins.length) bins[index] = (bins[index] ?? 0) + 1
    }
  }
  return total
}

const indexMap = (view: DataView, channels: number, signal?: AbortSignal) => {
  if (view.byteLength < 416) throw invalidInput('Truncated BCF map header')
  const height = view.getUint32(0, true)
  const width = view.getUint32(4, true)
  if (!width || !height || width * height > 1_048_576)
    throw limitExceeded('BCF maps require 1 to 1048576 pixels')
  if (view.getUint32(8, true) !== 4096 || view.getUint32(12, true) !== 1 || channels > 4096)
    throw unsupportedOperation('BCF maps require one 12-bit detector')
  const offsets = new Uint32Array(width * height)
  const empty = new Uint32Array(0)
  let spatialCounts = 0
  let pos = 416
  for (let y = 0; y < height; y++) {
    throwIfAborted(signal)
    if (pos + 4 > view.byteLength) throw invalidInput('Truncated BCF map row')
    if (view.getUint32(pos, true) !== width)
      throw unsupportedOperation('BCF maps require complete rows')
    pos += 4
    for (let i = 0; i < width; i++) {
      if (pos + 22 > view.byteLength) throw invalidInput('Truncated BCF pixel header')
      const x = view.getUint32(pos, true)
      const count = view.getUint16(pos + 4, true)
      const runChannels = view.getUint16(pos + 6, true)
      const mode = view.getUint16(pos + 12, true)
      const control = view.getUint16(pos + 14, true)
      const events = view.getUint16(pos + 16, true)
      const bytes = view.getUint32(pos + 18, true)
      const next = pos + 22 + bytes + (mode === 1 ? 0 : events * 2)
      if (
        view.getUint16(pos + 8, true) !== 0 ||
        view.getUint16(pos + 10, true) !== 12 ||
        mode < 1 ||
        mode > 3
      )
        throw unsupportedOperation('Unsupported BCF map packing')
      if (x >= width || offsets[y * width + x] || count > channels || runChannels > count)
        throw invalidInput('Invalid BCF pixel coordinates or channels')
      if (next > view.byteLength || (mode === 1 ? control !== 0 : control !== bytes || bytes < 4))
        throw invalidInput('Inconsistent BCF pixel payload')
      offsets[y * width + x] = pos
      spatialCounts += unpack(view, pos, 0, empty)
      if (!Number.isSafeInteger(spatialCounts))
        throw limitExceeded('BCF photon total exceeds safe integers')
      pos = next
    }
  }
  if (pos !== view.byteLength) throw unsupportedOperation('Unexpected trailing BCF map data')
  return { width, height, offsets, spatialCounts }
}

export const bcfMapDataset = (
  data: Uint8Array,
  db: XmlElement,
  energy: ScientificAxisDescriptor,
  summedCounts: number,
  resourceId: string,
  signal?: AbortSignal,
): ScientificDataset => {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const { width, height, offsets, spatialCounts } = indexMap(view, energy.length, signal)
  const sem = db.children.find(
    (c) => c.name === 'ClassInstance' && c.attributes.Type === 'TRTSEMData',
  )
  const axis = (id: 'x' | 'y', length: number): ScientificAxisDescriptor => {
    const field = id === 'x' ? 'DX' : 'DY'
    const step = sem ? Number(xmlChild(sem, field)?.text.replace(',', '.')) : undefined
    if (step === undefined || !Number.isFinite(step) || step <= 0)
      return { id, length, kind: 'space', coordinates: { type: 'index' } }
    return {
      id,
      length,
      kind: 'space',
      unit: 'µm',
      coordinates: { type: 'linear', origin: 0, step },
      calibration: { kind: 'embedded', resourceId, locator: `TRTSEMData/${field}` },
    }
  }
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: [axis('x', width), axis('y', height), energy],
    sampleType: 'uint32',
    components: [{ id: 'counts', kind: 'intensity', unit: 'counts' }],
    metadata: { bcf: { spatialCounts, summedCounts, spectrum: 'SpectrumData0' } },
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      // Decode a whole spectrum per pixel when iterating the cube. Repeated
      // XY planes would traverse the same encoded event lists for every bin.
      planeReads: {
        kind: 'ordered-axis-pairs',
        pairs: [
          ['energy', 'x'],
          ['x', 'y'],
        ],
      },
      seriesReads: { kind: 'axes', axes: ['energy'] },
    },
  })
  const format = { sampleType: 'uint32', channels: 1, planar: false } as const
  const dataset: ScientificDataset = {
    descriptor,
    async *readPlane(request: Readonly<ScientificPlaneReadRequest>) {
      const selection = normalizeScientificPlaneReadRequest(descriptor, request)
      if (selection.displayAxes[0] === 'energy') {
        const y = selection.fixedIndices.find((a) => a.axisId === 'y')?.index ?? 0
        const bins = new Uint32Array(selection.width)
        for (let x = selection.y; x < selection.y + selection.height; x++) {
          throwIfAborted(selection.signal)
          bins.fill(0)
          unpack(view, offsets[y * width + x] ?? 0, selection.x, bins)
          const data = new Uint8Array(bins.byteLength)
          const values = new DataView(data.buffer)
          for (let i = 0; i < bins.length; i++) values.setUint32(i * 4, bins[i] ?? 0)
          yield {
            x: selection.x,
            y: x,
            width: selection.width,
            height: 1,
            stride: data.byteLength,
            format,
            data,
          }
        }
        return
      }
      const channel = selection.fixedIndices.find((a) => a.axisId === 'energy')?.index ?? 0
      const { x, y, width: columns, height: rows } = selection
      const bin = new Uint32Array(1)
      const stride = columns * 4
      for (let start = y; start < y + rows; start += 32) {
        const end = Math.min(start + 32, y + rows)
        const output = new Uint8Array((end - start) * stride)
        const values = new DataView(output.buffer)
        let dest = 0
        for (let row = start; row < end; row++) {
          throwIfAborted(selection.signal)
          for (let col = x; col < x + columns; col++) {
            bin[0] = 0
            unpack(view, offsets[row * width + col] ?? 0, channel, bin)
            values.setUint32(dest, bin[0])
            dest += 4
          }
        }
        yield { x, y: start, width: columns, height: end - start, stride, format, data: output }
      }
    },
    async *readSeries(request: Readonly<ScientificSeriesReadRequest>) {
      const selection = normalizeScientificSeriesReadRequest(descriptor, request)
      throwIfAborted(selection.signal)
      const x = selection.fixedIndices.find((a) => a.axisId === 'x')?.index ?? 0
      const y = selection.fixedIndices.find((a) => a.axisId === 'y')?.index ?? 0
      const { start, length } = selection
      const bins = new Uint32Array(length)
      unpack(view, offsets[y * width + x] ?? 0, start, bins)
      const output = new Uint8Array(4 * length)
      const values = new DataView(output.buffer)
      for (let i = 0; i < length; i++) values.setUint32(4 * i, bins[i] ?? 0)
      yield { start, length, format, data: output }
    },
  }
  packedSpectra.set(dataset, {
    axisId: energy.id,
    readCounts(x, y, first, bins) {
      bins.fill(0)
      unpack(view, offsets[y * width + x] ?? 0, first, bins)
    },
  })
  return dataset
}
