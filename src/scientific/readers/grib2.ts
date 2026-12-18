import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { MemorySource, readExactly } from '../../source.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificDataset,
} from '../dataset.ts'
import { gribGrid, gribIdentification, gribProduct } from '../formats/grib2-metadata.ts'
import { gribBitmap, gribPacking, readGribPlane } from '../formats/grib2-packing.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { arrayDocument } from './shared.ts'

export const grib2ReaderDescriptor = Object.freeze({
  id: 'purejsimage/grib2',
  version: '1.0.0',
  format: 'GRIB2',
  extensions: Object.freeze(['grib2', 'grb2', 'grib', 'grb']),
  mediaTypes: Object.freeze(['application/x-grib2']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'multiple', axes: 'ranked' }),
})

const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
const header = (bytes: Uint8Array) =>
  bytes.length >= 16 && view(bytes).getUint32(0) === 0x47524942 && bytes[7] === 2

const parameters = new Map([
  ['0.0.0', { name: 'Temperature', unit: 'K' }],
  ['0.0.5', { name: 'Minimum temperature', unit: 'K' }],
  ['0.3.0', { name: 'Pressure', unit: 'Pa' }],
  ['0.3.1', { name: 'Pressure reduced to mean sea level', unit: 'Pa' }],
])

type Entry = { id: string; name: string; dataset: ScientificDataset }

const fields = async (context: Readonly<ScientificOpenContext>) => {
  const { source, id: resourceId } = context.primary
  const entries: Entry[] = []
  let expandedBudget = 32 * 1024 * 1024
  let bitmapBudget = 16 * 1024 * 1024
  let cursor = 0
  let message = 0
  while (cursor < source.size) {
    throwIfAborted(context.signal)
    const indicator = await readExactly(source, cursor, 16, context)
    if (!header(indicator)) throw invalidInput('Invalid GRIB2 message header')
    const discipline = view(indicator).getUint8(6)
    const size = Number(view(indicator).getBigUint64(8))
    if (!Number.isSafeInteger(size) || size < 179 || size > source.size - cursor)
      throw invalidInput('Invalid GRIB2 message length')
    const end = cursor + size - 4
    cursor += 16

    const section = async (number: number) => {
      throwIfAborted(context.signal)
      if (end - cursor < 5) throw invalidInput(`Missing GRIB2 section ${number}`)
      const prefix = view(await readExactly(source, cursor, 5, context))
      const length = prefix.getUint32(0)
      if (prefix.getUint8(4) !== number || length < 5 || length > end - cursor)
        throw invalidInput(`Invalid GRIB2 section ${number}`)
      const offset = cursor
      cursor += length
      return { offset, length }
    }
    const fixed = async (number: number, ...lengths: number[]) => {
      const info = await section(number)
      if (!lengths.includes(info.length))
        throw unsupportedOperation(`Unsupported GRIB2 section ${number} length`)
      // Section 5 can outlive subsequent bitmap and data reads on a borrowing source.
      const bytes = await readExactly(source, info.offset, info.length, context)
      return view(number === 5 && info.length >= 47 ? Uint8Array.from(bytes) : bytes)
    }
    const identity = gribIdentification(await fixed(1, 21))
    if (cursor + 5 <= end && (await readExactly(source, cursor + 4, 1, context))[0] === 2)
      await section(2)
    const grid = gribGrid(await fixed(3, 72, 65, 81))
    const count = grid.width * grid.height
    let previous: ReturnType<typeof gribBitmap> | undefined
    do {
      if (entries.length >= 1024) throw limitExceeded('GRIB2 exceeds 1024 fields')
      const productInfo = await section(4)
      if (productInfo.length < 34) throw invalidInput('Truncated GRIB2 product')
      const product = gribProduct(
        view(
          await readExactly(source, productInfo.offset, Math.min(58, productInfo.length), context),
        ),
        productInfo.length,
        identity.referenceTime,
      )
      const representation = await fixed(5, 21, 12, 23, 47, 49)
      const packing = gribPacking(representation)
      const mask = await section(6)
      if (mask.length < 6) throw invalidInput('Truncated GRIB2 bitmap')
      const indicator = view(await readExactly(source, mask.offset + 5, 1, context)).getUint8(0)
      const maskBytes = indicator === 0 ? Math.ceil(count / 8) : 0
      if (mask.length !== maskBytes + 6) throw invalidInput('Invalid GRIB2 bitmap length')
      let bitmap: ReturnType<typeof gribBitmap> | undefined
      if (indicator === 0) {
        bitmapBudget -= maskBytes
        if (bitmapBudget < 0) throw limitExceeded('GRIB2 bitmaps exceed 16 MiB')
        bitmap = gribBitmap(await readExactly(source, mask.offset + 6, maskBytes, context), count)
        previous = bitmap
      } else if (indicator === 254) {
        if (!previous) throw invalidInput('Missing earlier GRIB2 bitmap in this message')
        bitmap = previous
      } else if (indicator !== 255) {
        throw unsupportedOperation('Predefined GRIB2 bitmaps are unsupported')
      }
      if ((bitmap?.count ?? count) !== packing.count)
        throw invalidInput('GRIB2 packed count disagrees with grid or bitmap')
      const data = await section(7)
      const bits = packing.count * packing.bits
      let fieldSource = source
      let fieldOffset = data.offset + 5
      let fieldPacking = packing
      let missing: number | undefined
      let missingCount = count - packing.count
      const grouped = packing.template === 2 || packing.template === 3
      if ((packing.template === 41 && packing.bits > 0) || grouped) {
        expandedBudget -= grouped ? packing.count * 8 : bits / 8
        if (expandedBudget < 0 || data.length > 16777216)
          throw limitExceeded('GRIB2 compressed field exceeds limits')
        const encoded = await readExactly(source, fieldOffset, data.length - 5, context)
        if (packing.template === 41) {
          if (bitmap || grid.columnMajor)
            throw unsupportedOperation('GRIB2 PNG requires complete row-major coverage')
          const { decodeGridPng } = await import('../formats/grib2-compressed.ts')
          fieldSource = new MemorySource(
            await decodeGridPng(encoded, grid.width, grid.height, packing.bits, context.signal),
          )
        } else {
          const { complexGrid } = await import('../formats/grib2-compressed.ts')
          const result = complexGrid(encoded, representation, packing)
          fieldSource = new MemorySource(result.bytes)
          fieldPacking = { ...packing, bits: 64, template: 4 }
          missing = result.missing
          missingCount += result.missingCount
          if (bitmap && result.missingCount)
            throw unsupportedOperation('Cannot combine internal GRIB2 missing codes with a bitmap')
        }
        fieldOffset = 0
      } else if (data.length !== 5 + Math.ceil(bits / 8))
        throw invalidInput('Invalid GRIB2 packed data length')
      else if (bits % 8) {
        const tail = (await readExactly(source, cursor - 1, 1, context))[0] ?? 0
        if (tail & ((1 << (8 - (bits % 8))) - 1)) throw invalidInput('Nonzero GRIB2 data padding')
      }
      const code = `${discipline}.${product.parameterCategory}.${product.parameterNumber}`
      const parameter = parameters.get(code)
      const name = parameter?.name ?? `GRIB2 parameter ${code}`
      const projected = grid.gridTemplate !== 0
      const calibration = {
        kind: 'embedded',
        resourceId,
        locator: `Message ${message + 1}, grid template 3.${grid.gridTemplate}`,
      }
      const descriptor = normalizeScientificDatasetDescriptor({
        schemaVersion: 1,
        axes: [
          {
            id: projected ? 'x' : 'longitude',
            length: grid.width,
            kind: 'space',
            unit: projected ? 'm' : 'degrees_east',
            calibration,
            coordinates: { type: 'linear', origin: projected ? 0 : grid.longitude, step: grid.dx },
          },
          {
            id: projected ? 'y' : 'latitude',
            length: grid.height,
            kind: 'space',
            unit: projected ? 'm' : 'degrees_north',
            calibration,
            coordinates: { type: 'linear', origin: projected ? 0 : grid.latitude, step: grid.dy },
          },
        ],
        sampleType: 'float64',
        components: [
          { id: 'value', name, kind: 'scalar', ...(parameter ? { unit: parameter.unit } : {}) },
        ],
        ...(bitmap
          ? { noDataValue: Number.NaN }
          : missing === undefined
            ? {}
            : { noDataValue: missing }),
        metadata: {
          grib2: {
            message,
            discipline,
            ...identity,
            ...grid,
            ...product,
            dataRepresentationTemplateNumber: packing.template,
            bitmapIndicator: indicator,
            numberOfMissing: missingCount,
            ...(packing.template === 3
              ? { orderOfSpatialDifferencing: representation.getUint8(47) }
              : {}),
            numberOfValues: packing.count,
            bitsPerValue: packing.bits,
            referenceValue: packing.reference,
            binaryScaleFactor: packing.binaryScaleFactor,
            decimalScaleFactor: packing.decimalScaleFactor,
          },
        },
        capabilities: {
          regionReads: true,
          resolutionLevels: false,
          planeReads: {
            kind: 'ordered-axis-pairs',
            pairs: [projected ? ['x', 'y'] : ['longitude', 'latitude']],
          },
        },
      })
      const dataset: ScientificDataset = {
        descriptor,
        readPlane(request) {
          const selected = normalizeScientificPlaneReadRequest(descriptor, request)
          return readGribPlane(fieldSource, fieldOffset, grid, fieldPacking, bitmap, selected)
        },
      }
      entries.push({ id: `field/${entries.length}`, name, dataset })
    } while (cursor < end)
    if (view(await readExactly(source, end, 4, context)).getUint32(0) !== 0x37373737)
      throw invalidInput('Missing GRIB2 end marker')
    cursor += 4
    message++
    // Some ECMWF archives zero-pad each message to a 120-byte record boundary.
    if (cursor < source.size && (await readExactly(source, cursor, 1, context))[0] === 0) {
      const padding = (120 - (size % 120)) % 120
      if (
        !padding ||
        padding > source.size - cursor ||
        (await readExactly(source, cursor, padding, context)).some((byte) => byte !== 0)
      )
        throw invalidInput('Invalid GRIB2 record padding')
      cursor += padding
    }
  }
  if (!entries.length) throw invalidInput('Empty GRIB2 resource')
  return arrayDocument(context, grib2ReaderDescriptor, entries, { messages: message })
}

export const grib2Reader: ScientificReader = Object.freeze({
  descriptor: grib2ReaderDescriptor,
  matchesHeader: header,
  async probe(context: Readonly<ScientificOpenContext>) {
    const { source } = context.primary
    const prefix = await source.read(0, 16, context)
    if (!header(prefix)) return { confidence: 0 }
    const size = Number(view(prefix).getBigUint64(8))
    return { confidence: size >= 179 && size <= source.size ? 1 : 0 }
  },
  open: fields,
})
