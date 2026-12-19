import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { invalidInput, unsupportedOperation } from '../../errors.ts'
import type { EvidenceContext } from '../../evidence.ts'
import type { GeoRasterDataset } from '../../geo/contracts.ts'
import { openSentinelProduct } from '../../geo/readers/sentinel2-safe.ts'
import { readPlane, validateGrid } from '../../geo/satellite.ts'
import type {
  ScientificCompanionResolver,
  ScientificDatasetIdentity,
  ScientificResource,
} from '../../scientific/reader.ts'
import { normalizeScientificRelativeName } from '../../scientific/reader.ts'
import type { ImageSource } from '../../source.ts'
import { createSessionSourceIdentity } from '../../source-identity.ts'
import { describeAxis } from './inspect.ts'
import type { MeasurementDataset, MeasurementInspection, PreparedMeasurement } from './model.ts'
import {
  calculateNdvi,
  ndviDefinition,
  ndviSpecification,
  sentinelAxes,
  sentinelBand,
  sentinelGrid,
  sentinelReader,
} from './ndvi.ts'
import { type MeasurementRequest, measurementJson } from './request.ts'
import { type MeasurementLimits, ReadMeter, resourceBytes } from './source.ts'

function describe(id: string, ds: GeoRasterDataset): MeasurementDataset {
  const { sampleType, bands, grid: geometry, spatialReference } = ds.descriptor
  const quality = id === 'SCL_20m'
  const grid = sentinelGrid({ ...geometry, epsg: spatialReference.code }, quality ? 20 : 10)
  const band = bands[0]
  if (
    !band ||
    bands.length !== 1 ||
    band.name !== id ||
    sampleType !== (quality ? 'uint8' : 'uint16') ||
    band.categorical !== quality ||
    (quality && (band.scale !== undefined || band.offset !== undefined))
  )
    throw invalidInput('Invalid Sentinel-2 measurement band')
  const result: MeasurementDataset = {
    id,
    axes: Object.freeze(sentinelAxes(grid).map((a) => describeAxis(a))),
    sampleType,
    sampleUnit: quality ? 'code' : 'DN',
    rawReads: Object.freeze(['plane']),
    grid,
    ...(id === 'B04' || id === 'B08' ? { radiometry: sentinelBand(id, band) } : {}),
  }
  return Object.freeze(result)
}

function tiles(ds: GeoRasterDataset) {
  const { levels, primaryLevelId } = ds.descriptor
  const shape = levels.find((l) => l.id === primaryLevelId)?.storage.chunkShape
  return { tileWidth: shape?.[1], tileHeight: shape?.[0] }
}

function prepareRegion(
  request: MeasurementRequest,
  bands: ReadonlyMap<string, GeoRasterDataset>,
  inspection: MeasurementInspection,
  identityBytes: number,
  scope: 'full' | 'preview',
  evidence?: EvidenceContext,
): PreparedMeasurement {
  if (request.operation !== 'ndvi')
    throw unsupportedOperation('Sentinel-2 measurements support ndvi')
  const red = bands.get('B04'),
    nir = bands.get('B08')
  const quality = request.maskClouds ? bands.get('SCL_20m') : undefined
  if (!red || !nir)
    throw unsupportedOperation(inspection.operations[0]?.reason ?? 'Missing B04 or B08')
  if (request.maskClouds && !quality)
    throw unsupportedOperation(
      'Cloud screening requires SCL_20m. Set maskClouds to false to measure without screening.',
    )
  validateGrid(red.descriptor, nir.descriptor, 1)
  if (quality) validateGrid(red.descriptor, quality.descriptor, 2)
  const base = inspection.datasets.find((d) => d.id === 'B04')
  const other = inspection.datasets.find((d) => d.id === 'B08')
  if (!base?.grid || !base.radiometry || !other?.radiometry)
    throw invalidInput('Missing Sentinel-2 radiometry')
  const definition = ndviDefinition(
    request,
    base.grid,
    [base.radiometry, other.radiometry],
    [tiles(red), tiles(nir), ...(quality ? [tiles(quality)] : [])],
  )
  const specification = ndviSpecification(definition, identityBytes, inspection.limits, scope)
  return {
    dataset: red.scientificDataset,
    specification,
    async execute(embed, options) {
      const { signal } = options
      const { roi } = request
      const lease = evidence?.allocate('ndvi-region', specification.access.maxKernelBytes)
      try {
        const a = await readPlane(red, roi, false, signal)
        const b = await readPlane(nir, roi, false, signal)
        const q = definition.selection.quality
        const classes = q && quality ? await readPlane(quality, q.roi, true, signal) : undefined
        throwIfAborted(signal)
        if (
          !(a instanceof Uint16Array && b instanceof Uint16Array) ||
          (classes && !(classes instanceof Uint8Array))
        )
          throw invalidInput('Unexpected NDVI native sample type')
        const output = calculateNdvi(definition, a, b, classes)
        if (!embed) return output
        const samples = new Uint16Array(2 * a.length)
        for (let i = 0; i < a.length; i++) {
          samples[2 * i] = a[i] ?? 0
          samples[2 * i + 1] = b[i] ?? 0
        }
        return { ...output, samples, ...(classes ? { classes } : {}) }
      } finally {
        lease?.release()
      }
    },
  }
}

export async function acquireSentinel(
  source: ImageSource,
  companions: ScientificCompanionResolver | undefined,
  limits: Required<MeasurementLimits>,
  options: AbortOptions,
  verbose: boolean,
  primaryName = 'MTD_MSIL2A.xml',
  scope: 'full' | 'preview' = 'full',
) {
  const primary = normalizeScientificRelativeName(primaryName)
  const prefix = primary.slice(0, primary.lastIndexOf('/') + 1)
  const meter = new ReadMeter(limits)
  const names = new Map<string, string>()
  const bound = new Map<string, ScientificResource>()
  const ids = new Set<string>()
  const skipped: { datasetId: string; reason: string }[] = []
  const missing: string[] = []
  const document = await openSentinelProduct(
    {
      ...options,
      primary: { id: 'primary', name: primary, source: meter.measure(source) },
      companions: {
        async resolve(request) {
          if (request.kind !== 'relative-name')
            throw invalidInput('Unexpected SAFE companion request')
          const name = request.name
          const id = names.get(name) ?? (name.endsWith('/MTD_TL.xml') ? 'tile' : undefined)
          if (!id) throw invalidInput('Unknown Sentinel-2 measurement resource')
          const file = await companions?.resolve(request, options)
          throwIfAborted(options.signal)
          if (!file) {
            missing.push(id)
            return undefined
          }
          if (ids.has(file.id)) throw invalidInput('Repeated Sentinel-2 measurement resource')
          ids.add(file.id)
          const resource = { id, source: file.source, ...(file.name ? { name: file.name } : {}) }
          bound.set(name, resource)
          return { ...resource, source: meter.measure(resource.source) }
        },
      },
    },
    (id, filename) => {
      if (id === 'B04' || id === 'B08' || id === 'SCL_20m') {
        names.set(prefix + filename, id)
        return true
      }
      skipped.push({ datasetId: id, reason: 'Outside the NDVI band set.' })
      return false
    },
  )
  try {
    if (document && document.metadata.calibrationApplied !== false)
      throw unsupportedOperation('Expected raw SAFE digital numbers')
    const bands = new Map<string, GeoRasterDataset>()
    const datasets: MeasurementDataset[] = []
    for (const { id } of document?.datasets ?? []) {
      const ds = await document?.openDataset(id, options)
      if (!ds) throw invalidInput('Missing SAFE dataset')
      bands.set(id, ds)
      datasets.push(describe(id, ds))
    }
    for (const id of ['B04', 'B08', 'SCL_20m']) {
      if (!bands.has(id))
        skipped.push({
          datasetId: id,
          reason: missing.includes('tile')
            ? 'Missing tile metadata.'
            : missing.includes(id)
              ? 'Missing JP2 companion.'
              : ![...names.values()].includes(id)
                ? 'Absent from the product.'
                : 'No reference grid.',
        })
    }
    const absent = ['B04', 'B08'].filter((id) => !bands.has(id))
    const reason = missing.includes('tile')
      ? 'Missing Sentinel-2 tile metadata MTD_TL.xml.'
      : absent.length
        ? `NDVI requires native 10 m ${absent.join(' and ')}.`
        : null
    const available = [{ id: 'primary', source }, ...bound.values()].sort((a, b) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
    )
    const warnings = [
      'Only B04, B08 and SCL_20m headers are inspected for NDVI. Pixel reads require a JP2 tile-part scan.',
    ]
    if (!bands.has('SCL_20m'))
      warnings.push('SCL_20m is unavailable. Cloud screening is unsupported.')
    if (verbose)
      warnings.push(
        'Zero DN has no data. The BOA calibration applies to each band once. SCL classes 0, 1, 3, 8, 9 and 10 are excluded when screening.',
      )
    const inspection: MeasurementInspection = Object.freeze({
      schemaVersion: 1,
      reader: sentinelReader,
      datasets: Object.freeze(datasets),
      operations: Object.freeze([
        Object.freeze({
          operation: 'ndvi' as const,
          datasetId: 'B04',
          available: reason === null,
          reason,
        }),
      ]),
      missingCompanions: Object.freeze(missing),
      skipped: Object.freeze(skipped.map((s) => Object.freeze(s))),
      observedMetadata: meter.snapshot(),
      sourceBytes: resourceBytes(available),
      limits,
      warnings: Object.freeze(warnings),
    })
    measurementJson(inspection)
    return {
      meter,
      inspection,
      prepare(request: MeasurementRequest, evidence?: EvidenceContext) {
        const screen = request.operation === 'ndvi' && request.maskClouds
        const resources = available.filter((r) => screen || r.id !== 'SCL_20m')
        const prepared = prepareRegion(
          request,
          bands,
          inspection,
          resourceBytes(resources),
          scope,
          evidence,
        )
        const identity: ScientificDatasetIdentity = {
          kind: 'scientific-dataset',
          datasetId: 'B04',
          reader: sentinelReader,
          resources: resources.map(({ id, source }) => ({
            id,
            identity: createSessionSourceIdentity(source.size),
          })),
        }
        // Keep the exact objects hashed by this run. A second resolver call
        // could return unrelated bytes for the same relative name.
        const pinned: ScientificCompanionResolver = {
          async resolve(req) {
            if (req.kind !== 'relative-name') return undefined
            const file = bound.get(req.name)
            return file?.id === 'SCL_20m' && !screen ? undefined : file
          },
        }
        return { prepared, identity, resources, companions: pinned }
      },
      async close() {
        await document?.close?.()
      },
    }
  } catch (error) {
    await document?.close?.()
    throw error
  }
}
