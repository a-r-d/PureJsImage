import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { readExactly } from '../../source.ts'
import type { ScientificAxisDescriptor } from '../dataset.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { createContiguousArrayDataset } from './interchange-shared.ts'
import { microscopyLimits } from './microscopy-shared.ts'
import { arrayDocument } from './shared.ts'

export const nanoscopeReaderDescriptor = Object.freeze({
  id: 'purejsimage/nanoscope',
  version: '1.0.0',
  format: 'Bruker NanoScope raw images',
  extensions: Object.freeze(['spm']),
  mediaTypes: Object.freeze(['application/x-bruker-nanoscope']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'multiple', axes: 'xy' }),
})

const signature = /^\\\*File list\r\n\\Version: 0x[\da-fA-F]{8}\r\n/u
type Parameters = Map<string, string>

const required = (fields: Parameters, key: string) => {
  const value = fields.get(key)
  if (!value) throw invalidInput(`Missing NanoScope field ${key}`)
  return value
}

const integer = (raw?: string) => {
  if (!raw || !/^\d+$/u.test(raw) || !Number.isSafeInteger(Number(raw)))
    throw invalidInput('Invalid NanoScope integer')
  return Number(raw)
}

const header = async (context: ScientificOpenContext) => {
  const { source } = context.primary
  const decoder = new TextDecoder('latin1')
  const prefix = decoder.decode(await source.read(0, 256, context))
  if (!signature.test(prefix)) throw unsupportedOperation('Expected a NanoScope File list')
  const length = integer(/\r\n\\Data length: (\d+)\r\n/u.exec(prefix)?.[1])
  if (length > 262144) throw limitExceeded('NanoScope header exceeds 256 KiB')
  if (length < 256 || length > source.size) throw invalidInput('Invalid NanoScope header length')
  const bytes = await readExactly(source, 0, length, context)
  // Ctrl-Z ends the lists. The rest of the declared header is arbitrary padding.
  const end = bytes.indexOf(26)
  if (end < 0) throw invalidInput('Missing NanoScope Ctrl-Z terminator')
  const text = decoder.decode(bytes.subarray(0, end))
  if (!text.endsWith('\\*File list end\r\n'))
    throw invalidInput('Invalid NanoScope list terminator')
  const lines = text.split('\r\n', 8193)
  if (lines.length > 8192) throw limitExceeded('NanoScope header exceeds 8192 lines')
  const lists = new Map<string, Parameters>()
  const images: Parameters[] = []
  let fields: Parameters | undefined
  for (const line of lines.slice(0, -2)) {
    if (line.length > 2048) throw limitExceeded('NanoScope header line exceeds 2048 bytes')
    if (/\p{Cc}/u.test(line)) throw invalidInput('Control character in NanoScope parameter')
    if (line.startsWith('\\*')) {
      const name = line.slice(2).toLowerCase()
      fields = new Map()
      if (name === 'ciao image list') {
        if (images.length >= 64) throw limitExceeded('NanoScope exceeds 64 images')
        images.push(fields)
      } else {
        if (
          images.length ||
          ![
            'file list',
            'equipment list',
            'scanner list',
            'ciao scan list',
            'fast scan list',
            'temperature controller list',
          ].includes(name)
        )
          throw unsupportedOperation('Unsupported NanoScope list layout')
        if (lists.has(name)) throw invalidInput('Duplicate NanoScope parameter list')
        lists.set(name, fields)
      }
      continue
    }
    const delimiter = line.indexOf(': ')
    if (!fields || !line.startsWith('\\') || delimiter < 2)
      throw invalidInput('Invalid NanoScope parameter')
    const key = line.slice(1, delimiter).toLowerCase()
    const value = line.slice(delimiter + 2).trim()
    // Some 5.31 captures repeat exactly the same drive attenuation setting.
    if (fields.has(key) && (!/^@[23]:driveattenstate$/u.test(key) || fields.get(key) !== value))
      throw invalidInput(`Duplicate NanoScope parameter ${key}`)
    fields.set(key, value)
  }
  const file = lists.get('file list')
  const scanner = lists.get('scanner list')
  const scan = lists.get('ciao scan list')
  const fast = lists.get('fast scan list')
  if (
    !file ||
    !scanner ||
    !scan ||
    !fast ||
    !images.length ||
    integer(file.get('data length')) !== length
  )
    throw invalidInput('Incomplete NanoScope image header')
  if (
    scan.get('operating mode') !== 'Image' ||
    (scan.get('qnm mode') ?? 'Off') !== 'Off' ||
    fast.get('interleave mode') !== 'Disabled' ||
    fast.get('lift mode') !== 'Disabled'
  )
    throw unsupportedOperation('Only plain NanoScope image scans are supported')
  return { length, file, scanner, scan, images }
}

// The nominal Bytes/pixel field is insufficient. The three verified OL2BIG
// writers store each sample in a signed 32-bit word, even for 16-bit channels.
// Match both contexts and the exact version, then independently check each span.
const storage = (version: string, file: Parameters, image: Parameters) => {
  const nominal = integer(image.get('bytes/pixel'))
  const outer = required(file, 'start context')
  const inner = required(image, 'start context')
  if (
    inner === 'OL' &&
    nominal === 2 &&
    ((version === '0x05310001' && outer === 'OL2') ||
      (outer === 'OL2BIG' && (version === '0x05120000' || version === '0x07200000')))
  )
    return 2
  if (inner === 'OL' && nominal === 4 && outer === 'OL2BIG' && version === '0x10000102') return 4
  if (version === '0x05310001' && outer === 'OL' && inner === 'OL' && nominal === 2) return 2
  if (
    outer === 'OL2BIG' &&
    ((version === '0x09300201' && inner === 'OL1BIG' && (nominal === 2 || nominal === 4)) ||
      (version === '0x09700105' && inner === 'OL' && nominal === 2) ||
      (version === '0x10000108' && inner === 'OL1BIG' && nominal === 4))
  )
    return 4
  throw unsupportedOperation('Unsupported NanoScope version or storage layout')
}

const scanSize = (image: Parameters, scan: Parameters) => {
  const extent = required(image, 'scan size')
  const match = /^(\d+(?:\.\d+)?) (\d+(?:\.\d+)?) (nm|~m)$/u.exec(extent)
  const nominal = /^(\d+(?:\.\d+)?) nm$/u.exec(required(scan, 'scan size'))
  if (
    !match ||
    !nominal ||
    image.get('aspect ratio') !== '1:1' ||
    scan.get('aspect ratio') !== '1:1'
  )
    throw unsupportedOperation('NanoScope requires explicit square scan extents')
  const multiplier = match[3] === '~m' ? 1000 : 1
  const x = Number(match[1]) * multiplier
  const y = Number(match[2]) * multiplier
  if (!Number.isFinite(x) || x <= 0 || x !== y || x !== Number(nominal[1]))
    throw invalidInput('Inconsistent NanoScope scan extents')
  return x
}

const axis = (
  id: 'x' | 'y',
  length: number,
  extent: number,
  resourceId: string,
): ScientificAxisDescriptor => ({
  id,
  kind: 'space',
  length,
  unit: 'nm',
  coordinates: { type: 'linear', origin: 0, step: extent / length },
  calibration: {
    kind: 'derived',
    resourceId,
    locator: 'Ciao image list / Scan Size',
    formula: 'index * extentNm / resolution',
    note: 'Local to the first stored pixel center, in file order.',
  },
})

const scaleMetadata = (image: Parameters, scanner: Parameters, scan: Parameters) => {
  const scale = required(image, '@2:z scale')
  const offset = required(image, '@2:z offset')
  const reference = /^V \[(Sens\. [^\]]+)\] \(/u.exec(scale)?.[1]
  if (!reference && scale.startsWith('V (') && offset.startsWith('V (') && scale.includes('º/LSB)'))
    return { scale, offset, reference: null, sensitivity: '', applied: false }
  if (!reference || !offset.startsWith(`V [${reference}] (`))
    throw invalidInput('Missing or inconsistent NanoScope sensitivity reference')
  const key = `@${reference.toLowerCase()}`
  const sensitivity = scanner.get(key) ?? scan.get(key)
  if (!sensitivity?.startsWith('V ') || (scanner.has(key) && scan.has(key)))
    throw invalidInput('Unknown or ambiguous NanoScope sensitivity')
  // Retain the source strings for inspection. They are not a verified
  // physical conversion, and magnification is a display setting.
  return { scale, offset, reference, sensitivity, applied: false }
}

export const nanoscopeReader: ScientificReader = Object.freeze({
  descriptor: nanoscopeReaderDescriptor,
  matchesHeader: (prefix: Uint8Array) => prefix[0] === 92 && prefix[1] === 42,
  async probe(context: Readonly<ScientificOpenContext>) {
    const bytes = await context.primary.source.read(0, 64, context)
    return { confidence: signature.test(new TextDecoder().decode(bytes)) ? 1 : 0 }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    const { source, id: resourceId } = context.primary
    const { length, file, scanner, scan, images } = await header(context)
    const version = required(file, 'version')
    const width = integer(scan.get('samps/line'))
    const height = integer(scan.get('lines'))
    if (!width || !height) throw invalidInput('Empty NanoScope image')
    if (width > 65536 || height > 65536)
      throw limitExceeded('NanoScope dimensions exceed 65536 pixels')
    const datasets = []
    const names = new Set<string>()
    let next = length
    for (const [index, image] of images.entries()) {
      throwIfAborted(context.signal)
      const bytes = storage(version, file, image)
      const dataOffset = integer(image.get('data offset'))
      const dataLength = integer(image.get('data length'))
      if (
        dataOffset !== next ||
        dataLength !== width * height * bytes ||
        dataOffset > source.size - dataLength
      )
        throw invalidInput('Inconsistent NanoScope image extent')
      next = dataOffset + dataLength
      if (
        image.get('data type') !== 'AFM' ||
        (image.get('scan line') !== 'Main' &&
          !(
            image.get('scan line') === 'Interleave' &&
            (version === '0x07200000' ||
              (version === '0x05310001' && file.get('start context') === 'OL2'))
          )) ||
        (image.get('capture start line') ?? '0') !== '0' ||
        (image.get('invalid data flag') ?? 'None') !== 'None' ||
        (image.get('invalid data fill') ?? 'None') !== 'None' ||
        integer(image.get('samps/line')) !== width ||
        integer(image.get('number of lines')) !== height ||
        integer(image.get('valid data start x')) !== 0 ||
        integer(image.get('valid data start y')) !== 0 ||
        integer(image.get('valid data len x')) !== width ||
        integer(image.get('valid data len y')) !== height
      )
        throw unsupportedOperation('NanoScope requires complete main AFM scans')
      const label = required(image, '@2:image data')
      const channel = /^S \[[^\]]*\] "([^"]+)"$/u.exec(label)?.[1]
      const lineDirection = image.get('line direction')
      const frameDirection = image.get('frame direction')
      if (
        !channel ||
        (lineDirection !== 'Trace' && lineDirection !== 'Retrace') ||
        (frameDirection !== 'Up' && frameDirection !== 'Down')
      )
        throw unsupportedOperation('Unknown NanoScope channel or scan direction')
      const name = `${channel} (${lineDirection})`
      if (names.has(name)) throw invalidInput('Duplicate NanoScope channel and direction')
      names.add(name)
      const extent = scanSize(image, scan)
      const z = scaleMetadata(image, scanner, scan)
      const sourceSampleType = bytes === 2 ? 'int16' : 'int32'
      const axes = [axis('x', width, extent, resourceId), axis('y', height, extent, resourceId)]
      // The full-scale voltage spans the signed ADC range. Keep raw channels
      // in storage order alongside the bottom-up SurfaceTopography convention.
      if (
        (channel === 'Height' || channel === 'Height Sensor') &&
        image.get('start context') === 'OL' &&
        file.get('start context') !== 'OL' &&
        ['0x05120000', '0x05310001', '0x07200000', '0x10000102'].includes(version)
      ) {
        const volts = Number(/\)\s+([\d.]+) V$/u.exec(z.scale)?.[1])
        const sensitivity = Number(/^V ([\d.]+) nm\/V$/u.exec(z.sensitivity)?.[1])
        const scale = (volts * sensitivity) / 2 ** (8 * bytes)
        if (Number.isFinite(scale) && scale > 0 && /\)\s+0(?:\.0+)? V$/u.test(z.offset)) {
          const calibrated = createContiguousArrayDataset({
            source,
            dataOffset: dataOffset + (height - 1) * width * bytes,
            sourceSampleType,
            sourceLittleEndian: true,
            axes,
            axisStrides: [1, -width],
            components: [{ id: 'height', kind: 'scalar', unit: 'nm' }],
            transform: { scale, offset: 0 },
            limits: microscopyLimits,
            metadata: {
              nanoscope: {
                version,
                label,
                lineDirection,
                frameDirection,
                rawChannel: `channel/${index}`,
                z: { ...z, applied: true, scaleNm: scale },
                rowsReversed: true,
              },
            },
          })
          datasets.push({ id: `height/${index}`, name: `${name} nm`, dataset: calibrated })
        }
      }
      const dataset = createContiguousArrayDataset({
        source,
        dataOffset,
        sourceSampleType,
        sourceLittleEndian: true,
        axes,
        components: [{ id: 'counts', kind: 'scalar', name: channel, unit: 'counts' }],
        limits: microscopyLimits,
        metadata: {
          nanoscope: {
            version,
            label,
            lineDirection,
            frameDirection,
            rotation: scan.get('rotate ang.') ?? null,
            dataOffset,
            dataLength,
            nominalBytes: integer(image.get('bytes/pixel')),
            storedBytes: bytes,
            z,
          },
        },
      })
      datasets.push({ id: `channel/${index}`, name, dataset })
    }
    if (next !== source.size) throw invalidInput('Unexpected data after NanoScope images')
    return arrayDocument(context, nanoscopeReaderDescriptor, datasets, {
      version,
      headerBytes: length,
      rawCounts: true,
    })
  },
})
