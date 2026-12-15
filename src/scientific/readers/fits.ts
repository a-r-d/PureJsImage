import type { AbortOptions } from '../../abort.ts'
import { throwIfAborted } from '../../abort.ts'
import { invalidInput, unsupportedOperation } from '../../errors.ts'
import type { RasterBlock } from '../../raster.ts'
import type {
  NormalizedScientificDatasetDescriptor,
  ScientificAxisDescriptor,
  ScientificDataset,
  ScientificPlaneReadRequest,
} from '../dataset.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
} from '../dataset.ts'
import { toScientificDataset } from '../dataset-adapters.ts'
import type { FitsDocument, FitsHdu, FitsOpenOptions } from '../formats/fits.ts'
import { openFits } from '../formats/fits.ts'
import { probeFitsGzip } from '../formats/fits-compression.ts'
import type {
  ScientificDocument,
  ScientificOpenContext,
  ScientificReader,
  ScientificReaderDescriptor,
} from '../reader.ts'
import { createScientificDatasetIdentity, identifyScientificDataset } from '../reader.ts'
import { resourceHasHint } from './shared.ts'

export type {
  FitsDataset,
  FitsDocument,
  FitsHdu,
  FitsHeaderCard,
  FitsHeaderValue,
  FitsOpenOptions,
} from '../formats/fits.ts'
export type {
  FitsComplex,
  FitsTable,
  FitsTableCell,
  FitsTableColumn,
  FitsTableReadOptions,
  FitsTableRow,
  FitsTableValue,
} from '../formats/fits-tables.ts'
export { openFits }

const fitsCardBytes = 80

export const fitsReaderDescriptor: ScientificReaderDescriptor = Object.freeze({
  id: 'purejsimage/fits',
  version: '1.0.0',
  format: 'FITS',
  extensions: Object.freeze(['fits', 'fit', 'fts', 'fz', 'gz']),
  mediaTypes: Object.freeze(['application/fits', 'image/fits']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'multiple', axes: 'ranked' }),
})

const hasFitsSignature = (bytes: Uint8Array): boolean => {
  if (bytes.byteLength !== fitsCardBytes) return false
  let text = ''
  for (const byte of bytes) {
    if (byte < 0x20 || byte > 0x7e) return false
    text += String.fromCharCode(byte)
  }
  return text.startsWith('SIMPLE  =')
}

const cardString = (hdu: FitsHdu, keyword: string): string | undefined => {
  const value = hdu.cards.find((card) => card.kind === 'value' && card.keyword === keyword)?.value
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

const hduMetadata = (hdu: FitsHdu) => ({
  index: hdu.index,
  primary: hdu.primary,
  bitpix: hdu.bitpix,
  dimensions: hdu.dimensions,
  dataByteOffset: hdu.dataByteOffset,
  dataByteLength: hdu.dataByteLength,
  ...(hdu.extensionType === undefined ? {} : { extensionType: hdu.extensionType }),
  ...(hdu.compression === undefined ? {} : { compression: hdu.compression }),
  ...(hdu.tileDimensions === undefined ? {} : { tileDimensions: hdu.tileDimensions }),
  cards: hdu.cards.map((card) =>
    typeof card.value === 'bigint'
      ? { ...card, value: { kind: 'integer', decimal: card.value.toString() } }
      : card,
  ),
})

const fitsAxisKind = (name: string | undefined, index: number) => {
  const normalized = name?.toUpperCase() ?? ''
  if (/TIME|UTC|MJD/u.test(normalized)) return 'time' as const
  if (/FREQ|WAVE|ENER|VELO|VRAD|VOPT/u.test(normalized)) return 'spectral' as const
  return index < 2 ? ('space' as const) : ('other' as const)
}

// Only independent linear axes can be represented in the ranked descriptor.
// Parse their scale factors once, leaving full sky projections to astronomy.
const linearAxes = (hdu: FitsHdu) => {
  const values = new Map<string, number>()
  const coupled = new Set<number>()
  let matrix: string | undefined
  for (const { keyword, value } of hdu.cards) {
    const match = /^(CD|PC)([1-9]\d{0,2})_([1-9]\d{0,2})$/u.exec(keyword)
    if (match) {
      const [, kind, row, column] = match
      if (matrix && matrix !== kind) return
      matrix = kind
      if (row !== column && value !== 0) {
        coupled.add(Number(row))
        coupled.add(Number(column))
      }
    } else {
      // Never fall back to CDELT for a legacy or malformed matrix.
      if (/^(?:CD|PC)(?:\d+_\d+|\d{6})$/u.test(keyword)) return
      if (!/^(?:(?:CRVAL|CRPIX|CDELT|CROTA)\d+|WCSAXES)$/u.test(keyword)) continue
    }
    if (values.has(keyword)) return
    values.set(keyword, typeof value === 'number' ? value : Number.NaN)
  }
  const axes = values.get('WCSAXES') ?? 999
  if (!Number.isInteger(axes) || axes > 999) return
  return (axis: number, name: string) => {
    if (axis > axes || coupled.has(axis) || values.has(`CROTA${axis}`) || /^....-/u.test(name))
      return
    const reference = values.get(`CRVAL${axis}`)
    const referencePixel = values.get(`CRPIX${axis}`)
    if (reference === undefined || referencePixel === undefined) return
    // CD replaces CDELT. PC scales CDELT, with both defaulting to one.
    const keys = (
      matrix === 'CD' ? [`CD${axis}_${axis}`] : [`CDELT${axis}`, `PC${axis}_${axis}`]
    ).filter((key) => values.has(key))
    if (matrix === 'CD' && keys.length === 0) return
    const step = keys.reduce((scale, key) => scale * (values.get(key) ?? 1), 1)
    const origin = reference + (1 - referencePixel) * step
    if (!Number.isFinite(origin) || !Number.isFinite(step) || step === 0) return
    return { coordinates: { type: 'linear' as const, origin, step }, keys }
  }
}

const fitsAxis = (
  hdu: FitsHdu,
  index: number,
  length: number,
  resourceId: string,
  calibrate: ReturnType<typeof linearAxes>,
): ScientificAxisDescriptor => {
  const sourceAxis = index + 1
  const id = index === 0 ? 'x' : index === 1 ? 'y' : `axis-${sourceAxis}`
  const fallbackName = index === 0 ? 'X' : index === 1 ? 'Y' : `Axis ${sourceAxis}`
  const name = cardString(hdu, `CTYPE${sourceAxis}`) ?? fallbackName
  const unit = cardString(hdu, `CUNIT${sourceAxis}`)
  const linear = calibrate?.(sourceAxis, name)
  return {
    id,
    name,
    kind: fitsAxisKind(name, index),
    length,
    coordinates: linear?.coordinates ?? { type: 'index' },
    ...(unit === undefined ? {} : { unit }),
    ...(linear
      ? {
          calibration: {
            kind: 'derived',
            resourceId,
            locator: `fits:hdu:${hdu.index}/header:CRVAL${sourceAxis},CRPIX${sourceAxis},${[...linear.keys, `CUNIT${sourceAxis}`].join(',')}`,
            formula: 'fits-linear-wcs-v1',
          } as const,
        }
      : {}),
  }
}

class FitsRankedDataset implements ScientificDataset {
  readonly descriptor: NormalizedScientificDatasetDescriptor
  readonly #document: FitsDocument
  readonly #hdu: FitsHdu

  private constructor(
    document: FitsDocument,
    hdu: FitsHdu,
    descriptor: NormalizedScientificDatasetDescriptor,
  ) {
    this.#document = document
    this.#hdu = hdu
    this.descriptor = descriptor
  }

  static async create(
    document: FitsDocument,
    hdu: FitsHdu,
    resourceId: string,
  ): Promise<FitsRankedDataset> {
    const zeros = hdu.dimensions.slice(2).map(() => 0)
    const slice = toScientificDataset(await document.openImageSlice(hdu.index, zeros))
    const calibrate = linearAxes(hdu)
    const axes = hdu.dimensions.map((length, index) =>
      fitsAxis(hdu, index, length, resourceId, calibrate),
    )
    if (axes.length === 1) axes.push(fitsAxis(hdu, 1, 1, resourceId, calibrate))
    const descriptor = normalizeScientificDatasetDescriptor({
      schemaVersion: 1,
      axes,
      sampleType: slice.descriptor.sampleType,
      components: slice.descriptor.components,
      ...(slice.descriptor.noDataValue === undefined
        ? {}
        : { noDataValue: slice.descriptor.noDataValue }),
      metadata: { ...slice.descriptor.metadata, 'purejsimage:fits': hduMetadata(hdu) },
      capabilities: {
        regionReads: true,
        resolutionLevels: false,
        planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
      },
    })
    return new FitsRankedDataset(document, hdu, descriptor)
  }

  async *readPlane(request: Readonly<ScientificPlaneReadRequest>): AsyncIterable<RasterBlock> {
    const normalized = normalizeScientificPlaneReadRequest(this.descriptor, request)
    // Normalization enforces XY and orders the remaining indices by descriptor axis.
    const higherIndices = normalized.fixedIndices.map(({ index }) => index)
    const slice = toScientificDataset(
      await this.#document.openImageSlice(this.#hdu.index, higherIndices),
    )
    yield* slice.readPlane({ ...normalized, fixedIndices: [] })
  }
}

/** Configure FITS input and decode limits once for the registry. */
export const createFitsReader = (
  options: Readonly<Omit<FitsOpenOptions, 'signal'>> = {},
): ScientificReader => {
  const limits = Object.freeze({ ...options })
  return Object.freeze({
    descriptor: fitsReaderDescriptor,
    async probe(context: Readonly<ScientificOpenContext>) {
      throwIfAborted(context.signal)
      const source = context.primary.source
      const options = context.signal === undefined ? {} : { signal: context.signal }
      const prefix = await source.read(0, fitsCardBytes, options)
      const compressed = prefix[0] === 0x1f && prefix[1] === 0x8b
      const card = compressed
        ? await probeFitsGzip(
            await source.read(0, Math.min(4096, source.size), options),
            context.signal,
          )
        : prefix
      if (!card || !hasFitsSignature(card)) {
        return Object.freeze({ confidence: 0, reason: 'FITS SIMPLE card is absent' })
      }
      const hinted = resourceHasHint(
        context.primary,
        fitsReaderDescriptor.extensions,
        fitsReaderDescriptor.mediaTypes,
      )
      return Object.freeze({
        confidence: hinted ? 1 : 0.99,
        reason: hinted ? 'FITS signature and resource hint match' : 'FITS signature matches',
      })
    },
    async open(context: Readonly<ScientificOpenContext>): Promise<ScientificDocument> {
      throwIfAborted(context.signal)
      const fits = await openFits(
        context.primary.source,
        context.signal === undefined ? limits : { ...limits, signal: context.signal },
      )
      const supported = fits.hdus.filter(({ canOpenScientificRaster }) => canOpenScientificRaster)
      if (supported.length === 0 && fits.hdus.some((hdu) => hdu.compression !== undefined))
        throw unsupportedOperation('FITS document contains no supported compressed images')
      const entries = await Promise.all(
        supported.map(async (hdu) => {
          const id = `hdu-${hdu.index}`
          const identity = await createScientificDatasetIdentity({
            reader: fitsReaderDescriptor,
            datasetId: id,
            resources: [context.primary],
          })
          const dataset = identifyScientificDataset(
            await FitsRankedDataset.create(fits, hdu, context.primary.id),
            identity,
          )
          return Object.freeze({
            id,
            name:
              cardString(hdu, 'EXTNAME') ??
              (hdu.primary ? 'Primary image' : `Image HDU ${hdu.index}`),
            dataset,
            identity,
          })
        }),
      )
      throwIfAborted(context.signal)
      return Object.freeze({
        reader: Object.freeze({
          id: fitsReaderDescriptor.id,
          version: fitsReaderDescriptor.version,
        }),
        format: fitsReaderDescriptor.format,
        metadata: Object.freeze({ hduCount: fits.hdus.length }),
        datasets: Object.freeze(
          entries.map(({ id, name, dataset, identity }) =>
            Object.freeze({ id, name, descriptor: dataset.descriptor, identity }),
          ),
        ),
        async openDataset(id: string, options?: Readonly<AbortOptions>) {
          throwIfAborted(options?.signal ?? context.signal)
          const entry = entries.find((candidate) => candidate.id === id)
          if (entry === undefined) throw invalidInput(`Unknown FITS dataset ${id}`)
          return entry.dataset
        },
      })
    },
  })
}

export const fitsReader = createFitsReader()
