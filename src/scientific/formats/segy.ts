import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, truncatedInput, unsupportedOperation } from '../../errors.ts'
import { type RasterSampleType, rasterSampleBytes } from '../../raster.ts'
import { type ImageSource, readExactly } from '../../source.ts'
import type { ScientificAxisDescriptor } from '../dataset.ts'
import type { ScientificOpenContext } from '../reader.ts'

const sampleTypes = new Map<number, RasterSampleType>([
  [1, 'float64'], // IBM hexadecimal floats have a larger exponent range than IEEE float32.
  [2, 'int32'],
  [3, 'int16'],
  [5, 'float32'],
  [8, 'int8'],
])
const traceHeaderBytes = 240
const textHeaderBytes = 3200
const binaryHeaderBytes = 400
const maxTraces = 65536

const headerView = (bytes: Uint8Array) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const binaryView = async (context: ScientificOpenContext) =>
  headerView(await readExactly(context.primary.source, textHeaderBytes, binaryHeaderBytes, context))

export const probeSegy = async (context: ScientificOpenContext) => {
  if (context.primary.source.size < textHeaderBytes + binaryHeaderBytes + traceHeaderBytes + 1)
    return false
  const h = await binaryView(context)
  return (
    (sampleTypes.has(h.getUint16(24)) || sampleTypes.has(h.getUint16(24, true))) &&
    h.getUint16(16) > 0 &&
    h.getUint16(20) > 0
  )
}

const binaryHeader = async (context: ScientificOpenContext) => {
  const binary = await binaryView(context)
  // All supported sample format codes occupy one byte of a two-byte field.
  const little = sampleTypes.has(binary.getUint16(24, true))
  const formatCode = binary.getUint16(24, little)
  const sampleType = sampleTypes.get(formatCode)
  if (!sampleType) throw unsupportedOperation('Unsupported SEG-Y sample format')
  const revisionCode = binary.getUint16(300)
  // Some cropped F3 files store the revision word in the opposite byte order.
  if (revisionCode !== 0 && revisionCode !== 1 && revisionCode !== 256)
    throw unsupportedOperation('Unsupported SEG-Y revision')
  const samples = binary.getUint16(20, little)
  const intervalUs = binary.getUint16(16, little)
  const fixed = binary.getUint16(302, little)
  const extendedHeaders = binary.getInt16(304, little)
  if (!samples || !intervalUs || fixed > 1) throw invalidInput('Invalid SEG-Y binary header')
  if (extendedHeaders < 0) throw unsupportedOperation('Unknown SEG-Y extended header count')
  const sampleBytes = formatCode === 1 ? 4 : rasterSampleBytes(sampleType)
  const dataOffset = textHeaderBytes * (1 + extendedHeaders) + binaryHeaderBytes
  const traceBytes = traceHeaderBytes + sampleBytes * samples
  const count = (context.primary.source.size - dataOffset) / traceBytes
  if (count < 1) throw truncatedInput('Missing SEG-Y traces')
  if (!Number.isSafeInteger(count))
    throw invalidInput('SEG-Y file size disagrees with fixed trace length')
  if (count > maxTraces) throw limitExceeded('SEG-Y exceeds 65536 traces')
  return {
    little,
    formatCode,
    sampleType,
    revisionCode,
    samples,
    intervalUs,
    fixed: fixed === 1,
    extendedHeaders,
    dataOffset,
    traceBytes,
    count,
    measurementSystem: binary.getUint16(54, little),
    sortCode: binary.getInt16(28, little),
  }
}

type Trace = {
  index: number
  inline: number
  crossline: number
  cdp: number
  x: number
  y: number
}

const scaled = (value: number, scalar: number) => {
  if (![0, 1, 10, 100, 1000, 10000].includes(Math.abs(scalar)))
    throw unsupportedOperation('Unsupported SEG-Y scalar')
  return scalar < 0 ? value / -scalar : value * (scalar || 1)
}

const positionUnit = (code: number, system: number) => {
  if (code === 0) return null
  if (code === 1) return system === 1 ? 'm' : system === 2 ? 'ft' : null
  if (code === 2) return 'arcsec'
  if (code === 3) return 'deg'
  throw unsupportedOperation('Unsupported SEG-Y coordinate units')
}

const lineAxis = (
  id: 'inline' | 'crossline',
  numbers: number[],
  resourceId: string,
): ScientificAxisDescriptor => ({
  id,
  length: numbers.length,
  kind: 'index',
  coordinates: { type: 'lookup', values: numbers },
  calibration: {
    kind: 'embedded',
    resourceId,
    locator: id === 'inline' ? 'SEG-Y trace bytes 189-192' : 'SEG-Y trace bytes 193-196',
  },
})

const gridAxes = (traces: Trace[], resourceId: string) => {
  traces.sort((a, b) => a.inline - b.inline || a.crossline - b.crossline)
  const inlines = [...new Set(traces.map((t) => t.inline))]
  const crosslines = [...new Set(traces.map((t) => t.crossline))].sort((a, b) => a - b)
  if (
    (inlines.length === 1 && inlines[0] === 0) ||
    (crosslines.length === 1 && crosslines[0] === 0) ||
    inlines.length * crosslines.length !== traces.length ||
    traces.some(
      (trace, i) =>
        traces[i - 1]?.inline === trace.inline && traces[i - 1]?.crossline === trace.crossline,
    )
  )
    throw unsupportedOperation(
      'SEG-Y needs a complete unique inline/crossline grid or explicit trace-order geometry',
    )
  return [lineAxis('crossline', crosslines, resourceId), lineAxis('inline', inlines, resourceId)]
}

export const inspectSegy = async (
  context: ScientificOpenContext,
  geometry: 'grid' | 'trace-order',
) => {
  const { primary, signal } = context
  throwIfAborted(signal)
  const header = await binaryHeader(context)
  const { little, count, dataOffset, traceBytes, intervalUs, samples, fixed } = header
  const traces: Trace[] = []
  let delayMs = 0,
    offset = 0,
    coordinateUnits = 0
  let mismatchedCounts = 0,
    mismatchedIntervals = 0
  for (let index = 0; index < count; index++) {
    throwIfAborted(signal)
    const trace = headerView(
      await readExactly(primary.source, dataOffset + index * traceBytes, traceHeaderBytes, context),
    )
    const code = trace.getInt16(28, little)
    if (code !== 0 && code !== 1) throw unsupportedOperation('Unsupported SEG-Y trace type')
    const ns = trace.getUint16(114, little),
      dt = trace.getUint16(116, little)
    // The fixed-length flag makes the binary header authoritative. Some crops
    // retain stale per-trace lengths. Record these discrepancies explicitly.
    if (ns && ns !== samples) mismatchedCounts++
    if (dt && dt !== intervalUs) mismatchedIntervals++
    if (!fixed && (mismatchedCounts || mismatchedIntervals))
      throw unsupportedOperation('Variable or ambiguous SEG-Y trace sampling')
    const delay = scaled(trace.getInt16(108, little), trace.getInt16(214, little))
    const distance = trace.getInt32(36, little),
      units = trace.getUint16(88, little)
    if (index === 0) {
      delayMs = delay
      offset = distance
      coordinateUnits = units
    }
    if (distance !== offset)
      throw unsupportedOperation('SEG-Y gathers with varying offsets are unsupported')
    if (delay !== delayMs || units !== coordinateUnits)
      throw unsupportedOperation('Inconsistent SEG-Y trace timing or units')
    const scalar = trace.getInt16(70, little)
    traces.push({
      index,
      inline: trace.getInt32(188, little),
      crossline: trace.getInt32(192, little),
      cdp: trace.getInt32(20, little),
      x: scaled(trace.getInt32(180, little), scalar),
      y: scaled(trace.getInt32(184, little), scalar),
    })
  }
  throwIfAborted(signal)
  const axes: ScientificAxisDescriptor[] = [
    {
      id: 'sample',
      kind: 'time',
      unit: 'ms',
      length: samples,
      coordinates: { type: 'linear', origin: delayMs, step: intervalUs / 1000 },
      calibration: {
        kind: 'embedded',
        resourceId: primary.id,
        locator: 'SEG-Y binary bytes 3217-3218 and trace bytes 109-110, 215-216',
      },
    },
  ]
  if (geometry === 'grid') axes.push(...gridAxes(traces, primary.id))
  else axes.push({ id: 'trace', kind: 'index', length: count, coordinates: { type: 'index' } })
  const metadata = {
    ...header,
    geometry,
    delayMs,
    offset,
    coordinateUnits,
    coordinateUnit: positionUnit(coordinateUnits, header.measurementSystem),
    mismatchedCounts,
    mismatchedIntervals,
  }
  return { axes, traces, metadata }
}

// One sign bit, excess-64 base-16 exponent, and 24 fractional bits.
const ibmScale = Float64Array.from(
  { length: 256 },
  (_, code) => (code < 128 ? 1 : -1) * 2 ** (4 * ((code & 127) - 64) - 24),
)
const ibmToDouble = (bytes: Uint8Array, little: boolean) => {
  const source = headerView(bytes)
  const result = new Uint8Array(bytes.length * 2)
  const values = headerView(result)
  for (let i = 0; i < bytes.length; i += 4) {
    const word = source.getUint32(i, little)
    values.setFloat64(i * 2, (word & 0xffffff) * (ibmScale[word >>> 24] ?? 0))
  }
  return result
}

export const segyTraceSource = (
  source: ImageSource,
  scan: Awaited<ReturnType<typeof inspectSegy>>,
) => {
  const { metadata, traces } = scan
  const { sampleType, little, samples, traceBytes, dataOffset, formatCode } = metadata
  const outputBytes = rasterSampleBytes(sampleType)
  // Keep a header-sized gap between logical rows. This prevents packed-row
  // reads from crossing a trace boundary after inline/crossline sorting.
  const strideBytes = traceHeaderBytes + samples * outputBytes
  const stride = strideBytes / outputBytes
  const logical: ImageSource = {
    size: strideBytes * traces.length,
    async read(at, length, options) {
      const slot = Math.floor(at / strideBytes)
      const within = at % strideBytes
      const trace = traces[slot]
      if (
        !trace ||
        within < 0 ||
        within + length > samples * outputBytes ||
        within % outputBytes ||
        length % outputBytes
      )
        throw invalidInput('Invalid SEG-Y sample range')
      const start = dataOffset + trace.index * traceBytes + traceHeaderBytes
      if (formatCode === 1)
        return ibmToDouble(
          await readExactly(source, start + within / 2, length / 2, options),
          little,
        )
      return source.read(start + within, length, options)
    },
  }
  return { logical, stride }
}
