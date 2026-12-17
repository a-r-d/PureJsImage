import { throwIfAborted } from '../../abort.ts'
import { invalidInput, unsupportedOperation } from '../../errors.ts'
import type { RasterBlock } from '../../raster.ts'
import { readExactly } from '../../source.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  normalizeScientificSeriesReadRequest,
  type ScientificDataset,
  type ScientificPlaneReadRequest,
  type ScientificSeriesBlock,
  type ScientificSeriesReadRequest,
} from '../dataset.ts'
import { delayAxis, type PhotonTimeGate, selectTimeGate, timeGate } from '../formats/tcspc.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { checkExtent, indexAxis, viewOf } from './microscopy-shared.ts'
import { resourceHasHint, singleDatasetDocument } from './shared.ts'

export const sdtReaderDescriptor = Object.freeze({
  id: 'purejsimage/sdt',
  version: '1.0.0',
  format: 'Becker & Hickl SDT',
  extensions: Object.freeze(['sdt']),
  mediaTypes: Object.freeze(['application/x-becker-hickl-sdt']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'single', axes: 'ranked' }),
})

export interface SdtReaderOptions {
  /** Sum the counts at all delay coordinates in the inclusive time gate. */
  readonly timeGate?: PhotonTimeGate
}

const signature = (bytes: Uint8Array) =>
  bytes.length >= 42 &&
  viewOf(bytes).getUint32(2, true) === 42 &&
  /^\*IDENTIFICATION\s+ID\s*:\s*SPC Setup & Data File/.test(
    new TextDecoder().decode(bytes.subarray(42)).replace('\x04', ''),
  )

const readScan = async (context: Readonly<ScientificOpenContext>) => {
  const { source } = context.primary
  const bytes = await readExactly(source, 0, Math.min(128, source.size), context)
  if (!signature(bytes)) throw invalidInput('Expected an SDT setup and data file')
  const file = viewOf(bytes)
  let checksum = 0
  for (let i = 0; i < 42; i += 2) checksum += file.getUint16(i, true)
  if ((checksum & 0xffff) !== 0x55aa || file.getUint16(32, true) !== 0x5555)
    throw invalidInput('Invalid SDT file header or checksum')
  const revision = file.getUint16(0, true)
  const measurement = file.getUint32(24, true)
  const block = file.getUint32(14, true)
  const payloadSize = file.getUint32(20, true)
  const setup = file.getUint32(8, true)
  if (
    revision !== 0x024c ||
    file.getUint16(18, true) !== 1 ||
    file.getUint16(28, true) !== 1 ||
    file.getUint16(30, true) !== 203
  )
    throw unsupportedOperation('SDT requires one SPC-730 revision 12 data and measurement block')
  if (
    file.getUint16(6, true) < 54 ||
    42 + file.getUint16(6, true) > setup ||
    setup + file.getUint16(12, true) > measurement ||
    measurement + 203 > block
  )
    throw invalidInput('Overlapping SDT header sections')
  checkExtent(block, 22, source.size)
  const description = await readExactly(source, measurement, 203, context)
  if (new TextDecoder().decode(description.subarray(117, 124)) !== 'SPC-730')
    throw unsupportedOperation('SDT requires an SPC-730 measurement')
  const scan = viewOf(description)
  const bins = scan.getUint16(82, true)
  const width = scan.getUint32(173, true)
  const height = scan.getUint32(177, true)
  const tacRangeSeconds = scan.getFloat32(64, true)
  const tacGain = scan.getInt16(68, true)
  if (
    scan.getUint16(36, true) !== 9 ||
    scan.getUint16(90, true) !== 1 ||
    scan.getUint32(181, true) !== 1 ||
    scan.getUint32(185, true) !== 1
  )
    throw unsupportedOperation('SDT requires a single-channel mode 9 scan')
  if (
    !width ||
    !height ||
    width !== scan.getUint16(86, true) ||
    height !== scan.getUint16(88, true) ||
    !bins ||
    (bins & (bins - 1)) !== 0 ||
    !Number.isFinite(tacRangeSeconds) ||
    tacRangeSeconds <= 0 ||
    tacGain <= 0
  )
    throw invalidInput('Invalid SDT scan dimensions or time calibration')
  const record = viewOf(await readExactly(source, block, 22, context))
  if (record.getUint16(10, true) !== 0x0010)
    throw unsupportedOperation('SDT requires an uncompressed uint16 page block')
  const offset = record.getUint32(2, true)
  if (
    record.getUint16(12, true) !== 0 ||
    offset !== block + 22 ||
    payloadSize !== width * height * bins * 2 ||
    payloadSize !== record.getUint32(18, true) ||
    offset + payloadSize !== source.size ||
    record.getUint32(6, true) !== source.size
  )
    throw invalidInput('SDT page extent or measurement reference mismatch')
  const stepNs = (tacRangeSeconds * 1e9) / (tacGain * bins)
  return { width, height, bins, offset, stepNs, tacRangeSeconds, tacGain }
}

const decay = (
  context: Readonly<ScientificOpenContext>,
  scan: Awaited<ReturnType<typeof readScan>>,
  gate: ReturnType<typeof selectTimeGate>,
): ScientificDataset => {
  const { source, id } = context.primary
  const { width, height, bins, offset, stepNs, tacRangeSeconds, tacGain } = scan
  const axes = [indexAxis('x', width, 'space'), indexAxis('y', height, 'space')]
  if (!gate)
    axes.push(
      delayAxis(
        bins,
        stepNs,
        id,
        'SDT measurement description',
        'bin * tac_r * 1e9 / (tac_g * adc_re)',
      ),
    )
  const format = Object.freeze({
    sampleType: gate ? 'uint32' : 'uint16',
    channels: 1,
    planar: false,
  })
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes,
    sampleType: format.sampleType,
    components: [{ id: 'photons', kind: 'intensity', unit: 'counts' }],
    metadata: {
      sdt: { bins, stepNs, tacRangeSeconds, tacGain, ...(gate ? { timeGate: gate } : {}) },
    },
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
      ...(!gate ? { seriesReads: { kind: 'axes' as const, axes: ['delay'] } } : {}),
    },
  })

  async function* readPlane(
    request: Readonly<ScientificPlaneReadRequest>,
  ): AsyncIterable<RasterBlock> {
    const plane = normalizeScientificPlaneReadRequest(descriptor, request)
    const start = gate?.start ?? plane.fixedIndices[0]?.index ?? 0
    const length = gate?.length ?? 1
    // A pixel's delay bins are consecutive. Read no more than 1 MiB
    // including gaps between the selected intervals of adjacent pixels.
    const columns = Math.floor(1048576 / (bins * 2))
    for (let y = plane.y; y < plane.y + plane.height; y++) {
      for (let x = plane.x; x < plane.x + plane.width; x += columns) {
        throwIfAborted(plane.signal)
        const n = Math.min(columns, plane.x + plane.width - x)
        const first = (y * width + x) * bins + start
        const size = ((n - 1) * bins + length) * 2
        const input = viewOf(await readExactly(source, offset + first * 2, size, plane))
        throwIfAborted(plane.signal)
        const data = new Uint8Array(n * (gate ? 4 : 2))
        const output = viewOf(data)
        if (gate) {
          // Even 65,535 bins of 65,535 counts fit in uint32.
          for (let i = 0; i < n; i++) {
            let sum = 0
            const base = i * bins * 2
            for (let j = 0; j < length; j++) sum += input.getUint16(base + j * 2, true)
            output.setUint32(i * 4, sum)
          }
        } else {
          for (let i = 0; i < n; i++) output.setUint16(i * 2, input.getUint16(i * bins * 2, true))
        }
        yield { x, y, width: n, height: 1, stride: data.length, format, data }
      }
    }
  }

  async function* readSeries(
    request: Readonly<ScientificSeriesReadRequest>,
  ): AsyncIterable<ScientificSeriesBlock> {
    const series = normalizeScientificSeriesReadRequest(descriptor, request)
    const { start, length, fixedIndices, signal } = series
    const x = fixedIndices.find((entry) => entry.axisId === 'x')?.index ?? 0
    const y = fixedIndices.find((entry) => entry.axisId === 'y')?.index ?? 0
    throwIfAborted(signal)
    const first = (y * width + x) * bins + start
    const input = viewOf(await readExactly(source, offset + first * 2, length * 2, series))
    throwIfAborted(signal)
    const data = new Uint8Array(length * 2)
    const output = viewOf(data)
    for (let i = 0; i < data.length; i += 2) output.setUint16(i, input.getUint16(i, true))
    yield { start, length, format, data }
  }
  return Object.freeze({ descriptor, readPlane, ...(gate ? {} : { readSeries }) })
}

export const createSdtReader = (options: SdtReaderOptions = {}): ScientificReader => {
  const requested = timeGate(options.timeGate)
  return Object.freeze({
    descriptor: sdtReaderDescriptor,
    matchesHeader: signature,
    async probe(context: Readonly<ScientificOpenContext>) {
      const { primary } = context
      const { extensions, mediaTypes } = sdtReaderDescriptor
      if (!resourceHasHint(primary, extensions, mediaTypes)) return { confidence: 0 }
      const bytes = await primary.source.read(0, Math.min(128, primary.source.size), context)
      return { confidence: signature(bytes) ? 0.99 : 0 }
    },
    async open(context: Readonly<ScientificOpenContext>) {
      throwIfAborted(context.signal)
      const scan = await readScan(context)
      throwIfAborted(context.signal)
      const gate = selectTimeGate(requested, scan.bins, scan.stepNs)
      return singleDatasetDocument({
        context,
        reader: sdtReaderDescriptor,
        metadata: { width: scan.width, height: scan.height, bins: scan.bins, stepNs: scan.stepNs },
        datasetId: gate ? `gate-${gate.fromNs}-${gate.toNs}` : 'decay',
        dataset: decay(context, scan, gate),
      })
    },
  })
}
export const sdtReader = createSdtReader()
