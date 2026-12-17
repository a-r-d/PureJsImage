import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { bindImageSourceSignal, readExactly, SourceReader } from '../../source.ts'
import type { ScientificAxisDescriptor } from '../dataset.ts'
import { cameraSequence } from '../formats/spe-sif.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { indexAxis } from './microscopy-shared.ts'
import { singleDatasetDocument } from './shared.ts'

export const sifReaderDescriptor = Object.freeze({
  id: 'purejsimage/sif',
  version: '1.0.0',
  format: 'Andor SIF',
  extensions: Object.freeze(['sif']),
  mediaTypes: Object.freeze(['application/x-andor-sif']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'single', axes: 'ranked' }),
})

const signature = 'Andor Technology Multi-Channel File'
const integer = (raw?: string) => {
  if (!raw || !/^\d+$/u.test(raw) || !Number.isSafeInteger(Number(raw)))
    throw invalidInput('Invalid SIF integer')
  return Number(raw)
}
const numeric = (raw?: string) => {
  if (
    !raw ||
    !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/u.test(raw) ||
    !Number.isFinite(Number(raw))
  )
    throw invalidInput('Invalid SIF numeric field')
  return Number(raw)
}

const headerReader = (context: ScientificOpenContext) => {
  const reader = new SourceReader(
    bindImageSourceSignal(context.primary.source, context.signal),
    0,
    1024,
  )
  const buffer = new Uint8Array(8192)
  const decoder = new TextDecoder('latin1')
  const line = async () => {
    throwIfAborted(context.signal)
    let length = 0
    while (length < buffer.length) {
      if (reader.position >= 2_097_152) throw limitExceeded('SIF header exceeds 2 MiB')
      const byte = reader.readBufferedByte() ?? (await reader.readByte())
      if (byte === 10) return decoder.decode(buffer.subarray(0, length))
      buffer[length++] = byte
    }
    throw limitExceeded('SIF header line exceeds 8191 bytes')
  }
  // Each label's length starts immediately after the preceding label.
  const label = async () => {
    const length = integer(await line())
    if (!length || length > 128) throw invalidInput('Invalid SIF axis label length')
    return decoder.decode(await reader.read(length))
  }
  return { reader, line, label }
}

type Header = ReturnType<typeof headerReader>

// Step-and-glue acquisitions can store different coefficients for each
// exposure. Keep those as metadata, never as a common wavelength axis.
const frameCalibration = (bytes: Uint8Array) => {
  const end = bytes.indexOf(0)
  const text = new TextDecoder('latin1').decode(end === -1 ? bytes : bytes.subarray(0, end))
  const prefix = 'Calibration data for frame '
  const table: number[][] = []
  if (!text.startsWith(prefix)) return table
  for (const row of text.trimEnd().split(/\r?\n/u)) {
    const heading = `${prefix}${table.length + 1} : `
    if (!row.startsWith(heading)) throw invalidInput('Invalid SIF calibration frame number')
    const coefficients = row.slice(heading.length).split(', ').map(numeric)
    if (coefficients.length !== 4) throw invalidInput('Invalid SIF frame coefficients')
    table.push(coefficients)
  }
  return table
}

const acquisition = async ({ reader, line }: Header) => {
  if ((await line()) !== signature || (await line()) !== '65538 1')
    throw unsupportedOperation('Expected an inline Andor SIF acquisition')
  const fields = (await line()).split(' ')
  const version = integer(fields[0])
  if (![65559, 65564, 65567].includes(version) || fields.length !== (version === 65559 ? 61 : 77))
    throw unsupportedOperation('Unsupported SIF acquisition layout')
  const model = (await line()).trim()
  const detector = (await line()).trim().split(/ +/u)
  const width = integer(detector[0])
  const height = integer(detector[1])
  const pathLength = integer(detector[2])
  if (!model || detector.length !== 3 || !width || !height)
    throw invalidInput('Invalid SIF detector')
  if (width > 65536 || height > 65536) throw limitExceeded('SIF detector axis exceeds 65536 pixels')
  const filename = await line()
  if (
    filename.length !== pathLength &&
    !(filename.length === pathLength + 1 && filename.endsWith(' '))
  )
    throw invalidInput('Incorrect SIF filename length')
  const userText = (await line()).split(' ')
  if (userText[0] !== '65538' || userText.length !== 2)
    throw unsupportedOperation('Unsupported SIF user text layout')
  const bytes = integer(userText[1])
  if (bytes > 65536) throw limitExceeded('SIF user text exceeds 64 KiB')
  // The user area can contain arbitrary binary bytes, including newlines.
  const frameCoefficients = frameCalibration(await reader.read(bytes))
  if ((await line()) !== '') throw invalidInput('Invalid SIF user text terminator')
  const temperature = numeric(fields[5])
  const exposureSeconds = numeric(fields[12])
  const accumulations = integer(fields[15])
  if (exposureSeconds < 0 || !accumulations) throw invalidInput('Invalid SIF exposure settings')
  return {
    version,
    model,
    frameCoefficients,
    detectorWidth: width,
    detectorHeight: height,
    acquisitionTime: integer(fields[4]),
    temperatureCelsius: temperature === -999 ? null : temperature,
    exposureSeconds,
    accumulations,
    accumulationCycleSeconds: numeric(fields[13]),
    serialNumber: integer(fields[44]),
    softwareVersion: fields.slice(54, 58).join('.'),
  }
}

const calibration = async ({ line, label }: Header, version: number) => {
  const extended = version === 65567
  // The two instrument settings layouts have different lengths. Verify
  // their record tags before consuming the polynomial or the image shape.
  const records: string[] = []
  for (let i = 0; i < (extended ? 20 : 11); i++) records.push(await line())
  if (
    !records[0]?.startsWith('65538 ') ||
    !records[1]?.startsWith('65540 ') ||
    !records[8]?.startsWith(extended ? '65537 ' : '65536 ') ||
    (extended && (!records[11]?.startsWith('65539 ') || !records[18]?.startsWith('65538 ')))
  )
    throw unsupportedOperation('Unsupported SIF instrument settings')
  const codes = records.at(-1)?.split(' ')
  if (codes?.[0] !== (extended ? '65540' : '65539') || codes.length !== 7)
    throw unsupportedOperation('Unsupported SIF calibration layout')
  const coefficients = (await line()).trim().split(/ +/u).map(numeric)
  if (coefficients.length !== 4 || (await line()) !== '0 1 0 0' || (await line()) !== '0 1 0 0')
    throw unsupportedOperation('Unsupported SIF axis calibration')
  await line() // laser setting
  await line() // horizontal detector pitch, units vary with software version
  await line() // vertical detector pitch
  if (extended && (await line()) !== '1')
    throw unsupportedOperation('Unsupported SIF calibration flag')
  const horizontal = await label()
  const signal = await label()
  const vertical = await label()
  if (
    vertical !== 'Pixel number' ||
    (horizontal === 'Pixel number'
      ? codes[1] !== '\x01'
      : horizontal !== 'Wavelength' || codes[1] !== '\x02') ||
    (signal !== 'Counts' && signal !== 'Counts (Bg corrected per second)')
  )
    throw unsupportedOperation('SIF requires pixel or wavelength axes and a counts signal')
  return { horizontal, signal, coefficients }
}

const wavelengthAxis = (
  width: number,
  coefficients: number[],
  resourceId: string,
): ScientificAxisDescriptor => {
  const [a = 0, b = 0, c = 0, d = 0] = coefficients
  const values: number[] = []
  let direction = 0
  // Solis evaluates the polynomial at one-based detector columns.
  for (let i = 1; i <= width; i++) {
    const value = a + i * (b + i * (c + i * d))
    if (!Number.isFinite(value) || value <= 0) throw invalidInput('Invalid SIF wavelength')
    const previous = values.at(-1)
    if (previous !== undefined) {
      const step = Math.sign(value - previous)
      if (!step || (direction !== 0 && step !== direction))
        throw invalidInput('SIF wavelengths must be strictly monotonic')
      direction = step
    }
    values.push(value)
  }
  return {
    id: 'x',
    name: 'Wavelength',
    length: width,
    kind: 'spectral',
    unit: 'nm',
    coordinates: { type: 'lookup', values },
    calibration: {
      kind: 'derived',
      resourceId,
      locator: 'SIF wavelength coefficients',
      formula: 'a + b * i + c * i^2 + d * i^3, i = index + 1',
    },
  }
}

const shape = async ({ line }: Header, settings: Awaited<ReturnType<typeof acquisition>>) => {
  const layout = (await line()).split(' ').map(integer)
  const region = (await line()).split(' ').map(integer)
  const [version, left, top, right, bottom, frames, regions, total, pixels] = layout
  if (
    layout.length !== 9 ||
    version !== (settings.version === 65559 ? 65538 : 65541) ||
    left !== 1 ||
    bottom !== 1 ||
    top !== settings.detectorHeight ||
    right !== settings.detectorWidth ||
    regions !== 1 ||
    region.length !== 8 ||
    region[0] !== 65538 ||
    region[7] !== 0
  )
    throw unsupportedOperation('SIF requires one inline rectangular region per frame')
  const [, x1, y2, x2, y1, yBinning, xBinning] = region
  if (
    !x1 ||
    !x2 ||
    !y1 ||
    !y2 ||
    !xBinning ||
    !yBinning ||
    !frames ||
    x1 > x2 ||
    x2 > right ||
    y1 > y2 ||
    y2 > top
  )
    throw invalidInput('Invalid SIF region dimensions')
  if (frames > 65536) throw limitExceeded('SIF exceeds 65536 frames')
  const width = (x2 - x1 + 1) / xBinning
  const height = (y2 - y1 + 1) / yBinning
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    pixels !== width * height ||
    total !== frames * pixels
  )
    throw invalidInput('SIF frame sample counts disagree with binning')
  const timestamps: number[] = []
  for (let i = 0; i < frames; i++) timestamps.push(integer((await line()).trim()))
  const extended: number[] = []
  if (version === 65541) {
    const flag = await line()
    if (flag !== '0' && flag !== '1') throw unsupportedOperation('Unsupported SIF timestamp layout')
    if (flag === '1') for (let i = 0; i < frames; i++) extended.push(integer((await line()).trim()))
  }
  return {
    width,
    height,
    frames,
    region: { left: x1, top: y2, right: x2, bottom: y1, xBinning, yBinning },
    timestamps,
    extended,
  }
}

export const sifReader: ScientificReader = Object.freeze({
  descriptor: sifReaderDescriptor,
  matchesHeader: (bytes: Uint8Array) => bytes[0] === 65 && bytes[1] === 110,
  async probe(context: Readonly<ScientificOpenContext>) {
    const bytes = await context.primary.source.read(0, signature.length + 1, context)
    return { confidence: new TextDecoder().decode(bytes) === `${signature}\n` ? 1 : 0 }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    const input = headerReader(context)
    const settings = await acquisition(input)
    const labels = await calibration(input, settings.version)
    const grid = await shape(input, settings)
    const { width, height, frames, region } = grid
    const { source, id } = context.primary
    const dataOffset = input.reader.position
    const frameStride = width * height * 4
    const end = dataOffset + frames * frameStride
    if (end > source.size - 4) throw invalidInput('SIF primary sequence is truncated')
    const trailer = await readExactly(source, end, 4, context)
    if (
      trailer[0] !== 48 ||
      trailer[1] !== 10 ||
      (trailer[2] !== 48 && trailer[2] !== 49) ||
      trailer[3] !== 10
    )
      throw invalidInput('Invalid SIF primary sequence boundary')
    const frameCalibrations = settings.frameCoefficients.length
    if (frameCalibrations && frameCalibrations !== frames)
      throw invalidInput('SIF calibration count disagrees with the frame count')
    const calibrated = labels.horizontal === 'Wavelength' && frameCalibrations === 0
    if (calibrated && (region.xBinning !== 1 || width !== settings.detectorWidth))
      throw unsupportedOperation('SIF wavelengths require unbinned full-width columns')
    const metadata = {
      ...settings,
      ...labels,
      ...grid,
      dataOffset,
      trailingBytes: source.size - end,
    }
    const dataset = cameraSequence({
      source,
      dataOffset,
      frameStride,
      frames,
      sampleType: 'float32',
      x: calibrated
        ? wavelengthAxis(width, labels.coefficients, id)
        : indexAxis('x', width, 'space'),
      y: indexAxis('y', height, 'space'),
      unit: labels.signal === 'Counts' ? 'counts' : 'counts/s',
      metadata: { sif: metadata },
    })
    return singleDatasetDocument({
      context,
      reader: sifReaderDescriptor,
      metadata,
      datasetId: 'image',
      dataset,
    })
  },
})
