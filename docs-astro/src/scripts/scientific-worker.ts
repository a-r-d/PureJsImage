import { browserRuntime } from '../../../src/browser-runtime.ts'
import { radarView } from './scientific-radar.ts'
import { pngCodec } from '../../../src/codecs/png.ts'
import type { PixelBlock } from '../../../src/pixel.ts'
import { type RasterBlock, rasterToPixels } from '../../../src/raster.ts'
import {
  createScientificLibrary,
  exportScientificNpy,
  measureScientificPlane,
  normalizeScientificRelativeName,
  projectScientificVolume,
  readRegionSpectrum,
  reduceSpectralRange,
  reduceVirtualDetector,
  renderScientificPlane,
  sliceScientificVolume,
  supportsScientificPlaneRead,
  type ScientificPlaneMeasurement,
  type ScientificAxisDescriptor,
  type ScientificDataset,
  type ScientificDatasetSummary,
  type ScientificDocument,
  type ScientificMetadataObject,
  type ScientificMetadataValue,
  type ScientificRange,
  type ScientificResource,
} from '../../../src/scientific/index.ts'
import { loadCandidateScientificBrowserReaders } from '../../../src/scientific/browser.ts'
import { isSignalAxis } from '../../../src/scientific/spectral.ts'
import { BlobSource, BufferedSource, type ImageSource, MemorySource } from '../../../src/source.ts'
import { Uint8ArraySink } from '../../../src/sink.ts'
import type {
  ScientificDemoMode,
  ScientificDemoRenderSettings,
  ScientificOpenedMetadata,
  ScientificWorkerRequest,
  ScientificWorkerResponse,
} from './scientific-types.ts'

interface WorkerScope {
  onmessage: ((event: MessageEvent<ScientificWorkerRequest>) => void) | null
  postMessage(message: ScientificWorkerResponse, transfer?: readonly Transferable[]): void
}

const scope = globalThis as unknown as WorkerScope
let dataset: ScientificDataset | undefined
let document: ScientificDocument | undefined
let documentName = ''
let sourceBytes = 0
interface FileReads {
  bytes: number
  count: number
}
let fileReads: FileReads | undefined
let genericDocument = false
let cameraDataset: string | undefined
let latestSequence = 0
let currentRender: AbortController | undefined
let currentSpectrum: AbortController | undefined
let currentCrop: AbortController | undefined
let generation = 0
let latestDisplay:
  | { readonly width: number; readonly height: number; readonly pixels: Uint8ClampedArray }
  | undefined
const rangeCache = new Map<string, ScientificPlaneMeasurement>()

const post = (message: ScientificWorkerResponse, transfer: readonly Transferable[] = []): void => {
  scope.postMessage(message, transfer)
}

const errorMessage = (cause: unknown): string =>
  cause instanceof Error ? cause.message : 'Unknown scientific raster explorer error'

const inputSize = (input: ArrayBuffer | File): number =>
  input instanceof ArrayBuffer ? input.byteLength : input.size

const inputResource = (id: string, name: string, input: ArrayBuffer | File): ScientificResource =>
  Object.freeze({
    id,
    name,
    ...(input instanceof File && input.type.length > 0 ? { mediaType: input.type } : {}),
    source: input instanceof File ? new BlobSource(input) : new MemorySource(input),
  })

const isMetadataObject = (
  value: ScientificMetadataValue | undefined,
): value is ScientificMetadataObject =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

const formatMetadata = (
  active: ScientificDataset,
  key: string,
): ScientificMetadataObject | undefined => {
  const value = active.descriptor.metadata?.[key]
  return isMetadataObject(value) ? value : undefined
}

const metadataNumber = (
  metadata: ScientificMetadataObject | undefined,
  key: string,
): number | undefined => {
  const value = metadata?.[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

const metadataString = (
  metadata: ScientificMetadataObject | undefined,
  key: string,
): string | undefined => {
  const value = metadata?.[key]
  return typeof value === 'string' ? value : undefined
}

const axis = (active: ScientificDataset, id: string): ScientificAxisDescriptor | undefined =>
  active.descriptor.axes.find((candidate) => candidate.id === id)

const canOpenRaster = (summary: ScientificDatasetSummary): boolean =>
  summary.descriptor.capabilities.planeReads.kind !== 'none'

const defaultPlaneAxes = (
  active: ScientificDataset,
): readonly [ScientificAxisDescriptor, ScientificAxisDescriptor] => {
  const { axes, capabilities } = active.descriptor
  const { planeReads } = capabilities
  const x =
    axis(active, 'x') ??
    axis(active, 'column') ??
    axis(active, 'range') ??
    axes.find((a) => a.name === 'x')
  const y =
    axis(active, 'y') ??
    axis(active, 'row') ??
    axis(active, 'azimuth') ??
    axes.find((a) => a.name === 'y')
  if (x && y && supportsScientificPlaneRead(active.descriptor, [x.id, y.id])) return [x, y]
  if (planeReads.kind === 'ordered-axis-pairs') {
    const pair = planeReads.pairs[0]
    if (pair) {
      const horizontal = axis(active, pair[0])
      const vertical = axis(active, pair[1])
      if (horizontal && vertical) return [horizontal, vertical]
    }
  } else if (planeReads.kind === 'any-axis-pair') {
    // Unlabelled arrays use [..., rows, columns]. Keep leading indices fixed.
    if (axes.every((entry, index) => entry.id === `axis${index}` || entry.id === `dim${index}`)) {
      const column = axes.at(-1)
      const row = axes.at(-2)
      if (column && row) return [column, row]
    }
    if (axes[0] && axes[1]) return [axes[0], axes[1]]
  }
  throw new Error('This dataset has no readable image plane.')
}

const channelAxis = (active: ScientificDataset): ScientificAxisDescriptor | undefined =>
  active.descriptor.axes.find(
    (candidate) => candidate.kind === 'spectral' || candidate.kind === 'channel',
  )

const volumeAxis = (
  active: ScientificDataset,
  x: ScientificAxisDescriptor,
  y: ScientificAxisDescriptor,
): ScientificAxisDescriptor | undefined => {
  // A FITS cube can name its third image axis WAVE or FREQ. It still
  // navigates through slices, unlike an ENVI band controlled separately.
  const channel = formatMetadata(active, 'purejsimage:fits') ? undefined : channelAxis(active)
  return active.descriptor.axes.find(
    (candidate) =>
      candidate !== x && candidate !== y && candidate !== channel && candidate.length > 1,
  )
}

const fixedIndices = (
  active: ScientificDataset,
  displayAxes: readonly [string, string],
  selections: Readonly<Record<string, number>> = {},
) =>
  Object.freeze(
    active.descriptor.axes
      .filter((candidate) => !displayAxes.includes(candidate.id))
      .map((candidate) =>
        Object.freeze({ axisId: candidate.id, index: selections[candidate.id] ?? 0 }),
      ),
  )

const beginDataset = (opened: ScientificDataset, bytes: number, id: string): void => {
  cameraDataset =
    document?.reader.id === 'purejsimage/flir' && id === 'thermal'
      ? document.datasets.some((entry) => entry.id === 'visible')
        ? 'visible'
        : 'preview'
      : undefined
  dataset = opened
  sourceBytes = bytes
  generation += 1
  rangeCache.clear()
  latestDisplay = undefined
}

const axisStep = (selected: ScientificAxisDescriptor): number | undefined =>
  selected.coordinates.type === 'linear' ? selected.coordinates.step : undefined

const initialSpectralWindow = (axis: ScientificAxisDescriptor) => {
  const { coordinates } = axis
  if (!isSignalAxis(axis) || axis.length < 2) return {}
  const a =
    coordinates.type === 'linear'
      ? coordinates.origin
      : coordinates.type === 'lookup'
        ? coordinates.values[0]
        : undefined
  const b =
    coordinates.type === 'linear'
      ? coordinates.origin + coordinates.step
      : coordinates.type === 'lookup'
        ? coordinates.values[1]
        : undefined
  if (a === undefined || b === undefined) return {}
  return { spectralWindow: [Math.min(a, b), Math.max(a, b)] as const }
}

const modeForReader = (readerId: string): ScientificDemoMode =>
  readerId === 'purejsimage/gsf'
    ? 'surface'
    : readerId === 'purejsimage/envi'
      ? 'hyperspectral'
      : readerId === 'purejsimage/fits'
        ? 'fits'
        : readerId === 'purejsimage/mrc'
          ? 'mrc'
          : readerId === 'purejsimage/cbf'
            ? 'cbf'
            : 'generic'

const eventInterval = (doc: ScientificDocument) => {
  if (doc.reader.id !== 'purejsimage/evt3') return {}
  const window = doc.metadata.timeWindow
  if (!isMetadataObject(window)) return {}
  const { firstUs, lastUs } = doc.metadata
  const { fromUs, toUs } = window
  if (
    typeof firstUs !== 'number' ||
    typeof lastUs !== 'number' ||
    typeof fromUs !== 'number' ||
    typeof toUs !== 'number'
  )
    return {}
  return { events: { firstUs, lastUs, fromUs, toUs } }
}

const openedMetadata = (
  active: ScientificDataset,
  openedDocument: ScientificDocument,
  datasetId: string,
  name: string,
  bytes: number,
  generic: boolean,
): ScientificOpenedMetadata => {
  const [x, y] = defaultPlaneAxes(active)
  const channels = channelAxis(active)
  const volume = volumeAxis(active, x, y)
  const mode = generic ? 'generic' : modeForReader(openedDocument.reader.id)
  const spectralCenters = channels?.entries?.map((entry) => entry.spectral?.center ?? null)
  const actualCenters = spectralCenters?.filter((value): value is number => value !== null) ?? []
  const envi = formatMetadata(active, 'purejsimage:envi')
  const fits = formatMetadata(active, 'purejsimage:fits')
  const original = formatMetadata(
    active,
    'purejsimage:multidimensional-raster-dataset',
  )?.sourceMetadata
  const fitsValues = fits && isMetadataObject(original) ? original : undefined
  const blank = metadataString(fitsValues, 'BLANK')
  const mrc = formatMetadata(active, 'purejsimage:mrc')
  const cbf = formatMetadata(active, 'purejsimage:cbf')
  const detector = isMetadataObject(cbf?.detector) ? cbf.detector : undefined
  const pixelSizeX = axisStep(x)
  const pixelSizeY = axisStep(y)
  const enviFileType = metadataString(envi, 'fileType')
  const fitsHdu = metadataNumber(fits, 'index')
  const bitpix = metadataNumber(fits, 'bitpix')
  const byteOrder = metadataString(mrc, 'byteOrder')
  const mrcMode = metadataNumber(mrc, 'mode')
  const detectorName = metadataString(detector, 'detectorName')
  const exposureTimeSeconds = metadataNumber(detector, 'exposureTimeSeconds')
  const wavelengthAngstroms = metadataNumber(detector, 'wavelengthAngstroms')
  const sliceAxes = Object.freeze(
    volume === undefined
      ? (['xy'] as const)
      : [
          supportsScientificPlaneRead(active.descriptor, [x.id, y.id])
            ? ('xy' as const)
            : undefined,
          supportsScientificPlaneRead(active.descriptor, [x.id, volume.id])
            ? ('xz' as const)
            : undefined,
          supportsScientificPlaneRead(active.descriptor, [y.id, volume.id])
            ? ('yz' as const)
            : undefined,
        ].filter((value): value is 'xy' | 'xz' | 'yz' => value !== undefined),
  )
  const displayAxisPairs: (readonly [string, string])[] = [[x.id, y.id]]
  for (const horizontal of active.descriptor.axes) {
    for (const vertical of active.descriptor.axes) {
      if (
        horizontal.id !== vertical.id &&
        (horizontal !== x || vertical !== y) &&
        supportsScientificPlaneRead(active.descriptor, [horizontal.id, vertical.id])
      ) {
        displayAxisPairs.push(Object.freeze([horizontal.id, vertical.id]))
      }
    }
  }
  return {
    mode,
    name,
    width: x.length,
    height: y.length,
    bands: channels?.length ?? 1,
    sampleType: active.descriptor.sampleType,
    sourceBytes: bytes,
    readerId: openedDocument.reader.id,
    readerFormat: openedDocument.format,
    ...eventInterval(openedDocument),
    datasetId,
    datasets: Object.freeze(
      openedDocument.datasets.map((summary) =>
        Object.freeze({
          id: summary.id,
          name: summary.name ?? summary.id,
          canOpenRaster: canOpenRaster(summary),
        }),
      ),
    ),
    axes: Object.freeze(
      active.descriptor.axes.map((entry) =>
        Object.freeze({
          id: entry.id,
          name: entry.name ?? entry.id,
          kind: entry.kind,
          length: entry.length,
          ...(active.descriptor.capabilities.regionReads &&
          active.descriptor.components.length === 1
            ? initialSpectralWindow(entry)
            : {}),
          ...(entry.unit === undefined ? {} : { unit: entry.unit }),
        }),
      ),
    ),
    displayAxisPairs: Object.freeze(displayAxisPairs),
    levels: active.descriptor.levels.map(({ level, axisLengths }) => ({ level, axisLengths })),
    previewPixelLimit:
      !active.descriptor.capabilities.regionReads ||
      openedDocument.reader.id === 'purejsimage/odim-h5' ||
      openedDocument.reader.id === 'purejsimage/nexrad-level2' ||
      enviFileType === 'ENVI Classification'
        ? 0
        : openedDocument.reader.id === 'purejsimage/mirax'
          ? 4_194_304
          : 16_777_216,
    sliceAxes,
    ...(openedDocument.reader.id !== 'purejsimage/gsf' || channels?.entries?.[0]?.name === undefined
      ? {}
      : { title: channels.entries[0].name }),
    ...(channels?.entries?.[0]?.unit === undefined
      ? active.descriptor.components[0]?.unit === undefined
        ? {}
        : { valueUnit: active.descriptor.components[0].unit }
      : { valueUnit: channels.entries[0].unit }),
    ...(pixelSizeX === undefined
      ? {}
      : { pixelSizeX, physicalWidth: Math.abs(pixelSizeX) * x.length }),
    ...(pixelSizeY === undefined
      ? {}
      : { pixelSizeY, physicalHeight: Math.abs(pixelSizeY) * y.length }),
    ...(x.unit === undefined ? {} : { physicalUnit: x.unit }),
    ...(volume === undefined ? {} : { sizeZ: volume.length }),
    ...(spectralCenters === undefined ? {} : { channelCenters: Object.freeze(spectralCenters) }),
    ...(actualCenters.length === 0
      ? {}
      : { wavelengthMin: Math.min(...actualCenters), wavelengthMax: Math.max(...actualCenters) }),
    ...(channels?.unit === undefined ? {} : { wavelengthUnit: channels.unit }),
    ...(enviFileType === undefined
      ? {}
      : { enviFileType: enviFileType === 'ENVI Classification' ? enviFileType : 'ENVI Standard' }),
    ...(Array.isArray(envi?.classes) ? { classificationClasses: envi.classes.length } : {}),
    ...(fitsHdu === undefined ? {} : { fitsHdu }),
    ...(fits === undefined
      ? {}
      : {
          fitsPrimary: fits.primary === true,
          bscale: metadataString(fitsValues, 'BSCALE') ?? '1',
          bzero: metadataString(fitsValues, 'BZERO') ?? '0',
          ...(blank === undefined ? {} : { blank }),
        }),
    ...(bitpix === undefined ? {} : { bitpix }),
    ...(openedDocument.reader.id !== 'purejsimage/fits'
      ? {}
      : {
          fitsHdus: Object.freeze(
            openedDocument.datasets.map((summary) => ({
              index: Number.parseInt(summary.id.replace('hdu-', ''), 10),
              canOpenRaster: canOpenRaster(summary),
              label: summary.name ?? summary.id,
            })),
          ),
        }),
    ...(byteOrder === undefined ? {} : { byteOrder }),
    ...(mrcMode === undefined ? {} : { mrcMode }),
    ...(detectorName === undefined ? {} : { detectorName }),
    ...(exposureTimeSeconds === undefined ? {} : { exposureTimeSeconds }),
    ...(wavelengthAngstroms === undefined ? {} : { wavelengthAngstroms }),
  }
}

const openDocument = async (
  name: string,
  bytes: number,
  primary: ScientificResource,
  readerId?: string,
  companions?: readonly ScientificResource[],
  reads?: FileReads,
): Promise<void> => {
  const generic = reads !== undefined
  const byName = new Map(companions?.map((resource) => [resource.name, resource]))
  const companionResolver =
    companions === undefined
      ? undefined
      : Object.freeze({
          async resolve(
            request:
              | { readonly kind: 'relative-name'; readonly name: string }
              | { readonly kind: 'role'; readonly role: string; readonly relativeName?: string },
          ) {
            if (request.kind === 'relative-name') return byName.get(request.name)
            return (
              companions.find((resource) => resource.id === request.role) ??
              (request.relativeName === undefined ? undefined : byName.get(request.relativeName))
            )
          },
        })
  // Share one small file prefix across discovery and the shortlisted reader probes.
  // An explicit reader bypasses discovery and does not need this read.
  const source = readerId ? primary.source : new BufferedSource(primary.source, 4096)
  const readers =
    readerId === 'dicom-series'
      ? [
          (await import('../../../src/scientific/readers/dicom.ts')).createDicomSeriesReader({
            fileNames:
              companions?.flatMap((file) =>
                file.id !== primary.id && file.name ? [file.name] : [],
              ) ?? [],
          }),
        ]
      : await loadCandidateScientificBrowserReaders({
          ...(primary.name === undefined ? {} : { name: primary.name }),
          ...(primary.mediaType === undefined ? {} : { mediaType: primary.mediaType }),
          ...(readerId === undefined
            ? {
                header: await source.read(0, Math.min(2048, source.size)),
                companionNames: companions?.flatMap(({ name }) => (name ? [name] : [])) ?? [],
              }
            : { readerId }),
        })
  const library = createScientificLibrary({ readers })
  const openedDocument = await library.open({
    primary: { ...primary, source },
    ...(readerId === undefined
      ? {}
      : { readerId: readerId === 'dicom-series' ? 'purejsimage/dicom' : readerId }),
    ...(companionResolver === undefined ? {} : { companions: companionResolver }),
  })
  let opened: ScientificDataset
  let metadata: ScientificOpenedMetadata
  try {
    const first = openedDocument.datasets.find(canOpenRaster)
    if (!first) {
      throw new Error('No readable image plane. The explorer needs at least two display axes.')
    }
    opened = await openedDocument.openDataset(first.id)
    metadata = openedMetadata(opened, openedDocument, first.id, name, bytes, generic)
    await document?.close?.()
  } catch (cause) {
    await openedDocument.close?.()
    throw cause
  }
  document = openedDocument
  documentName = name
  fileReads = reads
  genericDocument = generic
  beginDataset(opened, bytes, metadata.datasetId)
  post({ type: 'opened', metadata })
}

const openGenericFiles = async (
  files: readonly File[],
  primaryIndex: number,
  readerId?: string,
  paths?: readonly string[],
): Promise<void> => {
  const primaryFile = files[primaryIndex]
  if (primaryFile === undefined) throw new Error('Choose a primary scientific file')
  const names = new Set<string>()
  const reads = { bytes: 0, count: 0 }
  const resources = files.map((file, index) => {
    const path = normalizeScientificRelativeName(paths?.[index] ?? file.name)
    if (names.has(path)) throw new Error(`Companion file name is ambiguous: ${path}`)
    names.add(path)
    const resource = inputResource(`file-${index}`, path, file)
    // Count completed File reads below the probe buffer, including companions.
    const source: ImageSource = {
      size: file.size,
      async read(offset, length, options) {
        const bytes = await resource.source.read(offset, length, options)
        reads.bytes += bytes.byteLength
        reads.count++
        return bytes
      },
    }
    return { ...resource, source }
  })
  post({ type: 'opening', message: 'Loading likely reader chunks and probing bounded metadata…' })
  const primary = resources[primaryIndex]
  if (primary === undefined) throw new Error('The primary scientific file is unavailable')
  await openDocument(
    primary.name ?? primaryFile.name,
    files.reduce((total, file) => total + file.size, 0),
    primary,
    readerId,
    resources,
    reads,
  )
}

const openGsfFile = async (name: string, data: ArrayBuffer | File): Promise<void> => {
  post({ type: 'opening', message: 'Reading GSF metadata…' })
  const bytes = inputSize(data)
  await openDocument(name, bytes, inputResource('primary', name, data), 'purejsimage/gsf')
}

const openEnviFiles = async (
  headerName: string,
  dataName: string,
  header: ArrayBuffer | File,
  data: ArrayBuffer | File,
): Promise<void> => {
  post({ type: 'opening', message: 'Parsing the ENVI header and validating the binary raster…' })
  const headerResource = inputResource('header', headerName, header)
  const dataResource = inputResource('data', dataName, data)
  await openDocument(
    `${headerName} + ${dataName}`,
    inputSize(header) + inputSize(data),
    headerResource,
    'purejsimage/envi',
    [headerResource, dataResource],
  )
}

const selectDataset = async (id: string): Promise<void> => {
  const openedDocument = document
  if (openedDocument === undefined) throw new Error('Open a scientific document first')
  const opened = await openedDocument.openDataset(id)
  const metadata = openedMetadata(
    opened,
    openedDocument,
    id,
    documentName,
    sourceBytes,
    genericDocument,
  )
  beginDataset(opened, sourceBytes, id)
  post({ type: 'opened', metadata })
}

const selectFitsHdu = (index: number): Promise<void> => selectDataset(`hdu-${index}`)

const selectEvents = async (
  request: Extract<ScientificWorkerRequest, { type: 'select-events' }>,
) => {
  const original = document
  if (original?.reader.id !== 'purejsimage/evt3') throw new Error('Open an EVT3 recording first.')
  const { selectEvt3Window } = await import('../../../src/scientific/readers/evt3.ts')
  if (document !== original) return
  const { fromUs, toUs, datasetId } = request
  const selected = selectEvt3Window(original, { fromUs, toUs })
  const polarity = original.datasets.findIndex((entry) => entry.id === datasetId)
  const next = selected.datasets[polarity]
  if (!next) throw new Error('Select an event polarity.')
  document = selected
  await selectDataset(next.id)
}

const openFitsFile = async (name: string, data: ArrayBuffer | File): Promise<void> => {
  post({ type: 'opening', message: 'Parsing FITS Header/Data Units…' })
  const bytes = inputSize(data)
  await openDocument(name, bytes, inputResource('primary', name, data), 'purejsimage/fits')
}

const openMrcFile = async (name: string, data: ArrayBuffer | File): Promise<void> => {
  post({ type: 'opening', message: 'Parsing the MRC2014 header and validating the volume…' })
  const bytes = inputSize(data)
  await openDocument(name, bytes, inputResource('primary', name, data), 'purejsimage/mrc')
}

const openCbfFile = async (name: string, data: ArrayBuffer | File): Promise<void> => {
  post({ type: 'opening', message: 'Parsing CBF metadata and validating detector counts…' })
  const bytes = inputSize(data)
  await openDocument(name, bytes, inputResource('primary', name, data), 'purejsimage/cbf')
}

const rangeOptions = (settings: ScientificDemoRenderSettings): ScientificRange => {
  if (settings.rangeMode === 'explicit') {
    return { mode: 'explicit', min: settings.rangeMin, max: settings.rangeMax }
  }
  if (settings.rangeMode === 'dataset') return { mode: 'dataset' }
  return { mode: 'percentile', low: settings.percentileLow, high: settings.percentileHigh }
}

const measuredRange = async (
  active: ScientificDataset,
  signal: AbortSignal,
  displayAxes: readonly [string, string],
  selectedIndices: Readonly<Record<string, number>>,
  settings: ScientificDemoRenderSettings,
  viewKey = '',
): Promise<ScientificPlaneMeasurement> => {
  const range = rangeOptions(settings)
  const key = `${generation}:${viewKey}:${JSON.stringify(selectedIndices)}:${range.mode}:${range.mode === 'percentile' ? `${range.low}:${range.high}` : range.mode === 'explicit' ? `${range.min}:${range.max}` : ''}`
  const cached = rangeCache.get(key)
  if (cached) return cached
  const measured = await measureScientificPlane(active, {
    signal,
    ...settings.viewport,
    plane: {
      displayAxes,
      fixedIndices: fixedIndices(active, displayAxes, selectedIndices),
      resolutionLevel: settings.viewport?.resolutionLevel ?? 0,
    },
    range,
  })
  if (rangeCache.size >= 128) rangeCache.clear()
  rangeCache.set(key, measured)
  return measured
}

const rgbaPixels = async (
  width: number,
  height: number,
  blocks: AsyncIterable<PixelBlock>,
  originX = 0,
  originY = 0,
): Promise<Uint8ClampedArray<ArrayBuffer>> => {
  const output = new Uint8ClampedArray(width * height * 4)
  for await (const block of blocks) {
    try {
      if (block.format !== 'rgb8')
        throw new Error(`Cannot display ${block.format} scientific pixels`)
      for (let row = 0; row < block.height; row += 1) {
        for (let x = 0; x < block.width; x += 1) {
          const source = row * block.stride + x * 3
          const target = ((block.y - originY + row) * width + block.x - originX + x) * 4
          output[target] = block.data[source] ?? 0
          output[target + 1] = block.data[source + 1] ?? 0
          output[target + 2] = block.data[source + 2] ?? 0
          output[target + 3] = 255
        }
      }
    } finally {
      block.release?.()
    }
  }
  return output
}

const renderChannel = async (
  active: ScientificDataset,
  signal: AbortSignal,
  displayAxes: readonly [string, string],
  selectedIndices: Readonly<Record<string, number>>,
  settings: ScientificDemoRenderSettings,
  palette = settings.palette,
  reliefEnabled = false,
  viewKey = '',
): Promise<{
  readonly pixels: Uint8ClampedArray<ArrayBuffer>
  readonly measurement: ScientificPlaneMeasurement
}> => {
  const measurement = await measuredRange(
    active,
    signal,
    displayAxes,
    selectedIndices,
    settings,
    viewKey,
  )
  const image = await renderScientificPlane(active, {
    ...settings.viewport,
    plane: {
      signal,
      displayAxes,
      resolutionLevel: settings.viewport?.resolutionLevel ?? 0,
      fixedIndices: fixedIndices(active, displayAxes, selectedIndices),
    },
    range: { mode: 'explicit', min: measurement.range.min, max: measurement.range.max },
    scale: settings.scale,
    palette,
    relief:
      reliefEnabled && settings.relief
        ? {
            azimuth: settings.reliefAzimuth,
            elevation: settings.reliefElevation,
            strength: settings.reliefStrength,
          }
        : false,
  })
  return {
    pixels: await rgbaPixels(image.width, image.height, image.pixels, image.x, image.y),
    measurement,
  }
}

// A sparse slide can distinguish an acquired black pixel from a missing tile.
const copyRgba = async (
  width: number,
  height: number,
  blocks: AsyncIterable<RasterBlock>,
  originX = 0,
  originY = 0,
) => {
  const pixels = new Uint8ClampedArray(width * height * 4)
  for await (const block of blocks) {
    try {
      if (block.format.planar || block.format.channels !== 4 || block.format.sampleType !== 'uint8')
        throw new Error('Expected interleaved RGBA bytes')
      for (let y = 0; y < block.height; y++) {
        const offset = y * block.stride
        pixels.set(
          block.data.subarray(offset, offset + block.width * 4),
          ((block.y - originY + y) * width + block.x - originX) * 4,
        )
      }
    } finally {
      block.release?.()
    }
  }
  return pixels
}

const cameraImage = async (
  doc: ScientificDocument,
  id: string,
  sequence: number,
  signal: AbortSignal,
) => {
  const image = await doc.openDataset(id)
  const [x, y] = defaultPlaneAxes(image)
  if (x.length * y.length > 16_777_216 || image.descriptor.sampleType !== 'uint8') return
  const range = { black: 0, white: 255 }
  const blocks = image.readPlane({ displayAxes: [x.id, y.id], fixedIndices: [], signal })
  const pixels = await rgbaPixels(
    x.length,
    y.length,
    rasterToPixels(blocks, {
      channels: [0, 1, 2],
      ranges: [range, range, range],
    }),
  )
  if (signal.aborted || doc !== document || sequence !== latestSequence) return
  cameraDataset = undefined
  post(
    {
      type: 'comparison',
      caption:
        'The first image shows raw detector counts. The two images have independent fields of view. No temperature calibration or alignment has been applied.',
      sequence,
      label: id === 'visible' ? 'Visible camera' : 'JPEG preview',
      width: x.length,
      height: y.length,
      pixels,
    },
    [pixels.buffer],
  )
}

const render = async (
  sequence: number,
  settings: ScientificDemoRenderSettings,
  signal: AbortSignal,
): Promise<void> => {
  const active = dataset
  const openedDocument = document
  if (!active || !openedDocument) throw new Error('Open a scientific raster before rendering')
  latestSequence = Math.max(latestSequence, sequence)
  const started = performance.now()
  const [x, y] = defaultPlaneAxes(active)
  const channels = channelAxis(active)
  const depth = volumeAxis(active, x, y)
  let displayed = active
  let displayAxes: readonly [string, string] = [x.id, y.id]
  let viewKey = ''
  let mapLabel: string | undefined
  let genericIndices: Readonly<Record<string, number>> = {}
  if (genericDocument) {
    displayAxes = settings.genericDisplayAxes
    if (!supportsScientificPlaneRead(active.descriptor, displayAxes)) {
      throw new Error('The selected ordered axis pair is not readable')
    }
    const map = settings.spectralMap
    genericIndices = Object.fromEntries(
      settings.genericFixedIndices
        .filter(({ axisId }) => axisId !== map?.spectralAxis)
        .map(({ axisId, index }) => [axisId, index]),
    )
    const detector = settings.detectorMap
    if (detector) {
      displayed = reduceVirtualDetector(active, detector)
      displayAxes = detector.scanAxes
      genericIndices = {}
      const positions = displayed.descriptor.axes.reduce((size, axis) => size * axis.length, 1)
      if (positions > 65_536 || positions * detector.width * detector.height > 33_554_432)
        throw new Error(
          'A detector preview allows 65,536 scan positions and 33,554,432 input samples. Use a smaller detector crop or read a scan region with reduceVirtualDetector.',
        )
      mapLabel = `Detector ${detector.reduction} · ${detector.width} × ${detector.height} at (${detector.x}, ${detector.y})`
    } else if (map) {
      const reduced = reduceSpectralRange(active, map)
      const unit = axis(active, map.spectralAxis)?.unit
      mapLabel = `${map.reduction === 'sum' ? 'Sum' : 'Mean'} of ${reduced.sourceIndices.length} channels · ${map.from}–${map.to}${unit ? ` ${unit}` : ''}`
      displayed = reduced
    }
    viewKey = JSON.stringify([displayAxes, map, detector, settings.viewport])
  } else if (depth !== undefined) {
    if (settings.projection === 'none') {
      const requestedSliceAxes =
        settings.sliceAxis === 'xz'
          ? ([x.id, depth.id] as const)
          : settings.sliceAxis === 'yz'
            ? ([y.id, depth.id] as const)
            : ([x.id, y.id] as const)
      const sliceAxis = supportsScientificPlaneRead(active.descriptor, requestedSliceAxes)
        ? settings.sliceAxis
        : 'xy'
      displayAxes =
        sliceAxis === 'xy' ? [x.id, y.id] : sliceAxis === 'xz' ? [x.id, depth.id] : [y.id, depth.id]
      const fixedAxis = sliceAxis === 'xy' ? depth.id : sliceAxis === 'xz' ? y.id : x.id
      displayed = sliceScientificVolume(active, {
        displayAxes,
        fixedIndices: fixedIndices(active, displayAxes, { [fixedAxis]: settings.sliceIndex }),
      })
    } else {
      displayed = projectScientificVolume(active, {
        displayAxes: [x.id, y.id],
        axis: depth.id,
        fixedIndices: fixedIndices(active, [x.id, y.id], { [depth.id]: 0 }).filter(
          (entry) => entry.axisId !== depth.id,
        ),
        mode: settings.projection,
      })
      displayAxes = [x.id, y.id]
    }
    viewKey = `${settings.projection}:${displayAxes.join('/')}:${settings.sliceIndex}`
  }
  const displayX = axis(displayed, displayAxes[0])
  const displayY = axis(displayed, displayAxes[1])
  if (displayX === undefined || displayY === undefined) {
    throw new Error('Displayed dataset omitted a selected axis')
  }
  const { viewport } = settings
  let displayWidth = viewport?.width ?? displayX.length
  let displayHeight = viewport?.height ?? displayY.length
  const channelId = channelAxis(displayed)?.id
  let pixels: Uint8ClampedArray<ArrayBuffer>
  let rangeLabel: string
  let selectionLabel: string | undefined
  let nativeRangeLabel: string | undefined
  const polar =
    openedDocument.reader.id === 'purejsimage/odim-h5'
      ? formatMetadata(active, 'odim')
      : openedDocument.reader.id === 'purejsimage/nexrad-level2'
        ? formatMetadata(active, 'nexrad')
        : undefined
  const radar =
    polar && displayAxes[0] === 'range' && displayAxes[1] === 'azimuth'
      ? radarView(displayed, polar, displayWidth, displayHeight)
      : undefined
  const envi = formatMetadata(active, 'purejsimage:envi')
  const { components, sampleType } = displayed.descriptor
  if (
    genericDocument &&
    metadataString(envi, 'fileType') !== 'ENVI Classification' &&
    (displayWidth > 16384 || displayHeight > 16384 || displayWidth * displayHeight > 16_777_216)
  )
    throw new Error(
      'Preview exceeds the canvas limit. Choose a smaller crop or a lower resolution.',
    )
  if (
    genericDocument &&
    components[0]?.kind === 'red' &&
    components[1]?.kind === 'green' &&
    components[2]?.kind === 'blue' &&
    (sampleType === 'uint8' || sampleType === 'uint16')
  ) {
    const blocks = displayed.readPlane({
      ...viewport,
      signal,
      displayAxes,
      fixedIndices: fixedIndices(displayed, displayAxes, genericIndices),
    })
    const range = { black: 0, white: sampleType === 'uint16' ? 65535 : 255 }
    pixels =
      sampleType === 'uint8' &&
      components[3]?.kind === 'alpha' &&
      components.length === 4 &&
      (openedDocument.reader.id === 'purejsimage/philips-tiff' ||
        openedDocument.reader.id === 'purejsimage/mirax')
        ? await copyRgba(displayWidth, displayHeight, blocks, viewport?.x, viewport?.y)
        : await rgbaPixels(
            displayWidth,
            displayHeight,
            rasterToPixels(blocks, {
              channels: [0, 1, 2],
              ranges: [range, range, range],
            }),
            viewport?.x,
            viewport?.y,
          )
    rangeLabel = `RGB 0–${range.white}`
    selectionLabel = viewport ? 'RGB' : 'RGB · level 0'
  } else if (
    openedDocument.reader.id === 'purejsimage/envi' &&
    metadataString(envi, 'fileType') === 'ENVI Classification'
  ) {
    const { renderEnviClassification } = await import('../../../src/scientific/readers/envi.ts')
    const image = renderEnviClassification(active, { maxWidth: 1_280, maxHeight: 1_280 })
    displayWidth = image.width
    displayHeight = image.height
    pixels = await rgbaPixels(image.width, image.height, image.pixels)
    rangeLabel = `${Array.isArray(envi?.classes) ? envi.classes.length : 0} declared class colors`
    selectionLabel = `ENVI Classification · ${Array.isArray(envi?.classes) ? envi.classes.length : 0} classes`
  } else if (
    openedDocument.reader.id === 'purejsimage/envi' &&
    !genericDocument &&
    settings.displayMode === 'composite'
  ) {
    const selectedChannels = [settings.red, settings.green, settings.blue]
    const rendered = []
    for (const channel of selectedChannels) {
      rendered.push(
        await renderChannel(
          displayed,
          signal,
          displayAxes,
          channelId === undefined ? {} : { [channelId]: channel },
          settings,
          'grayscale',
        ),
      )
    }
    pixels = new Uint8ClampedArray(displayX.length * displayY.length * 4)
    for (let index = 0; index < displayX.length * displayY.length; index += 1) {
      pixels[index * 4] = rendered[0]?.pixels[index * 4] ?? 0
      pixels[index * 4 + 1] = rendered[1]?.pixels[index * 4] ?? 0
      pixels[index * 4 + 2] = rendered[2]?.pixels[index * 4] ?? 0
      pixels[index * 4 + 3] = 255
    }
    rangeLabel = rendered
      .map(
        ({ measurement }) =>
          `${measurement.range.min.toPrecision(4)}–${measurement.range.max.toPrecision(4)}`,
      )
      .join(' / ')
    selectionLabel = selectedChannels
      .map((channel, index) => {
        const spectral = channels?.entries?.[channel]?.spectral
        return `${'RGB'[index]} band ${channel + 1}${spectral === undefined ? '' : ` (${spectral.center} ${spectral.unit ?? ''})`}`
      })
      .join('; ')
  } else {
    const channel = openedDocument.reader.id === 'purejsimage/envi' ? settings.channel : 0
    const selectedIndices = genericDocument
      ? genericIndices
      : channelId === undefined
        ? {}
        : { [channelId]: channel }
    const rendered = await renderChannel(
      radar?.dataset ?? displayed,
      signal,
      displayAxes,
      selectedIndices,
      settings,
      settings.palette,
      openedDocument.reader.id === 'purejsimage/gsf',
      viewKey,
    )
    pixels = rendered.pixels
    rangeLabel = `${rendered.measurement.range.min.toPrecision(6)}–${rendered.measurement.range.max.toPrecision(6)}`
    if (settings.rangeMode === 'dataset') nativeRangeLabel = rangeLabel
    if (genericDocument) {
      const labels = Object.entries(genericIndices).map(
        ([axisId, index]) => `${axis(active, axisId)?.name ?? axisId} index ${index}`,
      )
      if (mapLabel) labels.unshift(mapLabel)
      selectionLabel = labels.join(' · ') || undefined
    } else if (openedDocument.reader.id === 'purejsimage/envi') {
      const spectral = channels?.entries?.[channel]?.spectral
      selectionLabel =
        `Band ${channel + 1} of ${channels?.length ?? 1}${spectral === undefined ? '' : `, ${spectral.center} ${spectral.unit ?? ''}`}`.trim()
    } else if (depth !== undefined) {
      const sourceLabel =
        openedDocument.reader.id === 'purejsimage/fits'
          ? `HDU ${metadataNumber(formatMetadata(active, 'purejsimage:fits'), 'index') ?? 0}, `
          : ''
      selectionLabel =
        settings.projection === 'none'
          ? `${sourceLabel}${displayAxes[0] === x.id && displayAxes[1] === y.id ? 'XY' : displayAxes[0] === x.id ? 'XZ' : 'YZ'} slice ${settings.sliceIndex + 1}`
          : `${sourceLabel}${settings.projection} projection through ${depth.name ?? depth.id}`
    }
  }
  if (signal.aborted || sequence < latestSequence) return
  if (radar) {
    const sweep = radar.project(pixels)
    post({ type: 'comparison', sequence, ...sweep }, [sweep.pixels.buffer])
  } else if (polar) post({ type: 'hide-comparison', sequence })
  if (viewport) {
    const { resolutionLevel, x, y, width, height } = viewport
    selectionLabel = [
      selectionLabel,
      `Level ${resolutionLevel} · ${width} × ${height} at (${x}, ${y})`,
    ]
      .filter(Boolean)
      .join(' · ')
  }
  latestDisplay = {
    width: displayWidth,
    height: displayHeight,
    pixels: Uint8ClampedArray.from(pixels),
  }
  post(
    {
      type: 'rendered',
      sequence,
      width: displayWidth,
      height: displayHeight,
      pixels,
      renderMilliseconds: performance.now() - started,
      ...(fileReads ? { fileReads } : {}),
      rangeLabel,
      ...(selectionLabel === undefined ? {} : { selectionLabel }),
      ...(nativeRangeLabel === undefined ? {} : { nativeRangeLabel }),
    },
    [pixels.buffer],
  )
  if (cameraDataset) await cameraImage(openedDocument, cameraDataset, sequence, signal)
}

const downloadPng = async (): Promise<void> => {
  const sequence = latestSequence
  const display = latestDisplay
  if (!display) throw new Error('Render a scientific display before downloading it')
  const sink = new Uint8ArraySink()
  const createEncoder = pngCodec.createEncoder
  if (!createEncoder) throw new Error('PureJsImage PNG encoder is unavailable')
  const encoder = await createEncoder(sink, {
    width: display.width,
    height: display.height,
    pixelFormat: 'rgba8',
    options: {},
    runtime: browserRuntime,
  })
  await encoder.write({
    x: 0,
    y: 0,
    width: display.width,
    height: display.height,
    stride: display.width * 4,
    format: 'rgba8',
    data: new Uint8Array(
      display.pixels.buffer,
      display.pixels.byteOffset,
      display.pixels.byteLength,
    ),
  })
  await encoder.finish()
  const data = Uint8Array.from(sink.toUint8Array())
  post({ type: 'png', sequence, data }, [data.buffer])
}

const regionSpectrum = async (
  request: Extract<ScientificWorkerRequest, { type: 'region-spectrum' }>,
  signal: AbortSignal,
) => {
  const active = dataset
  if (!active || !genericDocument) throw new Error('Open a spectral image first.')
  const { spectralAxis, region, settings, token } = request
  const channels = axis(active, spectralAxis)?.length
  if (!channels || channels > 65536 || region.width * region.height * channels > 4194304)
    throw new Error(
      'Choose a smaller region. A plot can read up to 4,194,304 samples and 65,536 channels.',
    )
  const spectrum = await readRegionSpectrum(active, {
    ...region,
    resolutionLevel: settings.viewport?.resolutionLevel ?? 0,
    signal,
    spectralAxis,
    reduction: 'mean',
    displayAxes: settings.genericDisplayAxes,
    fixedIndices: settings.genericFixedIndices.filter(({ axisId }) => axisId !== spectralAxis),
  })
  if (signal.aborted) return
  post({ type: 'spectrum', token, spectrum }, [spectrum.coordinates.buffer, spectrum.values.buffer])
}

scope.onmessage = (event): void => {
  const request = event.data
  if (request.type === 'cancel-crop') {
    currentCrop?.abort()
    return
  }
  if (request.type === 'export-crop') {
    currentCrop?.abort()
    const controller = new AbortController()
    currentCrop = controller
    const { token, region, settings } = request
    if (!dataset || !genericDocument || settings.spectralMap || settings.detectorMap) {
      post({ type: 'crop-error', token, message: 'Select a single native plane first.' })
      return
    }
    void exportScientificNpy(dataset, {
      ...region,
      displayAxes: settings.genericDisplayAxes,
      fixedIndices: settings.genericFixedIndices,
      signal: controller.signal,
    })
      .then(({ npy, sidecar }) => {
        if (!controller.signal.aborted) post({ type: 'crop', token, npy, sidecar }, [npy.buffer])
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted)
          post({ type: 'crop-error', token, message: errorMessage(cause) })
      })
    return
  }
  if (request.type !== 'download-png') currentSpectrum?.abort()
  if (request.type === 'cancel-spectrum') return
  if (request.type === 'region-spectrum') {
    const controller = new AbortController()
    currentSpectrum = controller
    void regionSpectrum(request, controller.signal).catch((cause: unknown) => {
      if (!controller.signal.aborted)
        post({ type: 'spectrum-error', token: request.token, message: errorMessage(cause) })
    })
    return
  }
  if (request.type !== 'download-png') currentRender?.abort()
  if (request.type !== 'download-png') currentCrop?.abort()
  let operation: Promise<void>
  if (request.type === 'open-generic') {
    operation = openGenericFiles(
      request.files,
      request.primaryIndex,
      request.readerId,
      request.paths,
    )
  } else if (request.type === 'open-gsf') operation = openGsfFile(request.name, request.data)
  else if (request.type === 'open-envi') {
    operation = openEnviFiles(request.headerName, request.dataName, request.header, request.data)
  } else if (request.type === 'open-fits') operation = openFitsFile(request.name, request.data)
  else if (request.type === 'open-mrc') operation = openMrcFile(request.name, request.data)
  else if (request.type === 'open-cbf') operation = openCbfFile(request.name, request.data)
  else if (request.type === 'select-fits-hdu') operation = selectFitsHdu(request.index)
  else if (request.type === 'select-dataset') operation = selectDataset(request.id)
  else if (request.type === 'select-events') operation = selectEvents(request)
  else if (request.type === 'download-png') operation = downloadPng()
  else {
    const controller = new AbortController()
    currentRender = controller
    operation = render(request.sequence, request.settings, controller.signal).catch(
      (cause: unknown) => {
        if (!controller.signal.aborted) throw cause
      },
    )
  }
  const sequence = latestSequence
  void operation.catch((cause: unknown) =>
    post({
      type: 'error',
      ...(request.type === 'render' || request.type === 'download-png' ? { sequence } : {}),
      message: errorMessage(cause),
    }),
  )
}
