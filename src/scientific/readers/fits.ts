import type { AbortOptions } from '../../abort.ts'
import { throwIfAborted } from '../../abort.ts'
import { ImageError, invalidInput, unsupportedOperation } from '../../errors.ts'
import type { RasterBlock } from '../../raster.ts'
import { readWcsHeader } from '../astronomy/wcs-header.ts'
import type {
  NormalizedScientificDatasetDescriptor,
  ScientificAxisDescriptor,
  ScientificDataset,
  ScientificPlaneReadRequest,
} from '../dataset.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificMetadataObject,
  normalizeScientificPlaneReadRequest,
} from '../dataset.ts'
import { toScientificDataset } from '../dataset-adapters.ts'
import type { FitsDocument, FitsHdu, FitsHeaderValue, FitsOpenOptions } from '../formats/fits.ts'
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

const cardValue = (hdu: FitsHdu, keyword: string): FitsHeaderValue | undefined =>
  hdu.cards.find((card) => card.kind === 'value' && card.keyword === keyword)?.value

const cardNumber = (hdu: FitsHdu, keyword: string): number | undefined => {
  const value = cardValue(hdu, keyword)
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

const cardString = (hdu: FitsHdu, keyword: string): string | undefined => {
  const value = cardValue(hdu, keyword)
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

const fitsValueMetadata = (value: FitsHeaderValue): unknown =>
  typeof value === 'bigint' ? Object.freeze({ kind: 'integer', decimal: value.toString() }) : value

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
  cards: hdu.cards.map((card) => ({
    keyword: card.keyword,
    kind: card.kind,
    ...(card.value === undefined ? {} : { value: fitsValueMetadata(card.value) }),
    ...(card.comment === undefined ? {} : { comment: card.comment }),
    ...(card.text === undefined ? {} : { text: card.text }),
    raw: card.raw,
  })),
})

const fitsAxisKind = (name: string | undefined, index: number) => {
  const normalized = name?.toUpperCase() ?? ''
  if (/TIME|UTC|MJD/u.test(normalized)) return 'time' as const
  if (/FREQ|WAVE|ENER|VELO/u.test(normalized)) return 'spectral' as const
  return index < 2 ? ('space' as const) : ('other' as const)
}

const linearAxis = (hdu: FitsHdu, axis: number, name: string) => {
  const reference = cardNumber(hdu, `CRVAL${axis}`)
  const referencePixel = cardNumber(hdu, `CRPIX${axis}`)
  // A projected or algorithmic CTYPE needs more than a linear transform.
  if (reference === undefined || referencePixel === undefined || /^....-/u.test(name)) return
  try {
    const { matrix, values, axes, cd } = readWcsHeader(hdu, (index) => index === axis)
    if (axis > axes || values.has(`CROTA${axis}`)) return
    const keys = (cd ? [`CD${axis}_${axis}`] : [`CDELT${axis}`, `PC${axis}_${axis}`]).filter(
      (key) => values.has(key),
    )
    if (keys.length === 0) return
    const step = matrix(axis, axis)
    const origin = reference + (1 - referencePixel) * step
    if (!Number.isFinite(origin) || !Number.isFinite(step) || step === 0) return
    return { coordinates: Object.freeze({ type: 'linear' as const, origin, step }), keys }
  } catch (error) {
    // Coupled or unsupported WCS still permits uncalibrated pixel reads.
    if (!(error instanceof ImageError)) throw error
    return
  }
}

const fitsAxis = (
  hdu: FitsHdu,
  index: number,
  length: number,
  resourceId: string,
): ScientificAxisDescriptor => {
  const sourceAxis = index + 1
  const id = index === 0 ? 'x' : index === 1 ? 'y' : `axis-${sourceAxis}`
  const fallbackName = index === 0 ? 'X' : index === 1 ? 'Y' : `Axis ${sourceAxis}`
  const name = cardString(hdu, `CTYPE${sourceAxis}`) ?? fallbackName
  const unit = cardString(hdu, `CUNIT${sourceAxis}`)
  const linear = linearAxis(hdu, sourceAxis, name)
  return Object.freeze({
    id,
    name,
    kind: fitsAxisKind(name, index),
    length,
    coordinates: linear?.coordinates ?? Object.freeze({ type: 'index' as const }),
    ...(unit === undefined ? {} : { unit }),
    ...(linear
      ? {
          calibration: {
            kind: 'derived',
            resourceId,
            locator: `fits:hdu:${hdu.index}/header:CRVAL${sourceAxis},CRPIX${sourceAxis},${linear.keys.join(',')},CUNIT${sourceAxis}`,
            formula: 'fits-linear-wcs-v1',
          } as const,
        }
      : {}),
  })
}

class FitsRankedDataset implements ScientificDataset {
  readonly descriptor: NormalizedScientificDatasetDescriptor
  readonly #document: FitsDocument
  readonly #hdu: FitsHdu
  readonly #higherAxisIds: readonly string[]

  private constructor(
    document: FitsDocument,
    hdu: FitsHdu,
    descriptor: NormalizedScientificDatasetDescriptor,
  ) {
    this.#document = document
    this.#hdu = hdu
    this.descriptor = descriptor
    this.#higherAxisIds = Object.freeze(
      hdu.dimensions.slice(2).map((_, index) => `axis-${index + 3}`),
    )
  }

  static async create(
    document: FitsDocument,
    hdu: FitsHdu,
    resourceId: string,
  ): Promise<FitsRankedDataset> {
    const zeros = Object.freeze(hdu.dimensions.slice(2).map(() => 0))
    const slice = toScientificDataset(await document.openImageSlice(hdu.index, zeros))
    const axes = hdu.dimensions.map((length, index) => fitsAxis(hdu, index, length, resourceId))
    if (axes.length === 1) axes.push(fitsAxis(hdu, 1, 1, resourceId))
    const metadata = normalizeScientificMetadataObject({
      ...(slice.descriptor.metadata ?? {}),
      'purejsimage:fits': hduMetadata(hdu),
    })
    const descriptor = normalizeScientificDatasetDescriptor({
      schemaVersion: 1,
      axes,
      sampleType: slice.descriptor.sampleType,
      components: slice.descriptor.components,
      ...(slice.descriptor.noDataValue === undefined
        ? {}
        : { noDataValue: slice.descriptor.noDataValue }),
      metadata,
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
    if (normalized.displayAxes[0] !== 'x' || normalized.displayAxes[1] !== 'y') {
      throw unsupportedOperation('FITS scientific datasets currently display the first two axes')
    }
    const higherIndices = this.#higherAxisIds.map(
      (axisId) => normalized.fixedIndices.find((entry) => entry.axisId === axisId)?.index ?? 0,
    )
    const slice = toScientificDataset(
      await this.#document.openImageSlice(this.#hdu.index, higherIndices),
    )
    for await (const block of slice.readPlane({
      displayAxes: ['x', 'y'],
      fixedIndices: [],
      resolutionLevel: 0,
      x: normalized.x,
      y: normalized.y,
      width: normalized.width,
      height: normalized.height,
      ...(normalized.signal === undefined ? {} : { signal: normalized.signal }),
    })) {
      yield block
    }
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
