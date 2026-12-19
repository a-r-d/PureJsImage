import { createSpectrumPanel, imagePoint } from './scientific-spectra.ts'
import type {
  ScientificCrop,
  ScientificDemoMode,
  ScientificDemoRenderSettings,
  ScientificOpenedMetadata,
  ScientificWorkerResponse,
} from './scientific-types.ts'
import { isDedicatedWorkerMessage } from './worker-message.ts'

type ElementConstructor<ElementType extends Element> = { new (): ElementType }

const requiredElement = <ElementType extends Element>(
  id: string,
  Constructor: ElementConstructor<ElementType>,
): ElementType => {
  const candidate = document.getElementById(id)
  if (!(candidate instanceof Constructor))
    throw new Error(`Scientific explorer element #${id} is missing`)
  return candidate
}

export const startScientificExplorer = (): void => {
  const modeGeneric = requiredElement('scientific-mode-generic', HTMLButtonElement)
  const modeSurface = requiredElement('scientific-mode-surface', HTMLButtonElement)
  const modeHyperspectral = requiredElement('scientific-mode-hyperspectral', HTMLButtonElement)
  const modeFits = requiredElement('scientific-mode-fits', HTMLButtonElement)
  const modeMrc = requiredElement('scientific-mode-mrc', HTMLButtonElement)
  const modeCbf = requiredElement('scientific-mode-cbf', HTMLButtonElement)
  const genericSource = requiredElement('scientific-generic-source', HTMLElement)
  const genericFiles = requiredElement('scientific-generic-files', HTMLInputElement)
  const showAxes = requiredElement('scientific-show-axes', HTMLButtonElement)
  const events = requiredElement('scientific-events', HTMLElement)
  const fromUs = requiredElement('scientific-events-from', HTMLInputElement)
  const toUs = requiredElement('scientific-events-to', HTMLInputElement)
  const recording = requiredElement('scientific-events-recording', HTMLElement)
  const crop = requiredElement('scientific-crop', HTMLDetailsElement)
  const cropLevel = requiredElement('crop-level', HTMLSelectElement)
  const levelField = requiredElement('crop-level-field', HTMLLabelElement)
  const previewActions = requiredElement('crop-preview-actions', HTMLElement)
  const previewCrop = requiredElement('crop-preview', HTMLButtonElement)
  const resetCrop = requiredElement('crop-reset', HTMLButtonElement)
  let viewport: ScientificCrop | undefined
  const detectorControls = requiredElement('detector-controls', HTMLElement)
  const detectorActive = requiredElement('detector-active', HTMLElement)
  let scanAxes: readonly [string, string] | undefined
  let detectorMap: ScientificDemoRenderSettings['detectorMap']
  const cropX = requiredElement('crop-x', HTMLInputElement)
  const cropY = requiredElement('crop-y', HTMLInputElement)
  const cropWidth = requiredElement('crop-width', HTMLInputElement)
  const cropHeight = requiredElement('crop-height', HTMLInputElement)
  const cropLinks = requiredElement('crop-links', HTMLElement)
  const cropArray = requiredElement('crop-array', HTMLAnchorElement)
  const cropSidecar = requiredElement('crop-sidecar', HTMLAnchorElement)
  const cropStatus = requiredElement('crop-status', HTMLElement)
  const prepareCrop = requiredElement('crop-prepare', HTMLButtonElement)
  const genericFolder = requiredElement('scientific-generic-folder', HTMLInputElement)
  const missingZarr = requiredElement('scientific-zarr-missing', HTMLElement)
  const zarrMetadata = requiredElement('scientific-zarr-metadata', HTMLInputElement)
  const genericPrimary = requiredElement('scientific-generic-primary', HTMLSelectElement)
  const genericReader = requiredElement('scientific-generic-reader', HTMLSelectElement)
  const openGeneric = requiredElement('scientific-open-generic', HTMLButtonElement)
  const surfaceSource = requiredElement('scientific-surface-source', HTMLElement)
  const enviSource = requiredElement('scientific-envi-source', HTMLElement)
  const fitsSource = requiredElement('scientific-fits-source', HTMLElement)
  const mrcSource = requiredElement('scientific-mrc-source', HTMLElement)
  const cbfSource = requiredElement('scientific-cbf-source', HTMLElement)
  const surfaceSample = requiredElement('scientific-sample-surface', HTMLButtonElement)
  const enviSample = requiredElement('scientific-sample-envi', HTMLButtonElement)
  const classificationSample = requiredElement(
    'scientific-sample-classification',
    HTMLButtonElement,
  )
  const fitsSample = requiredElement('scientific-sample-fits', HTMLButtonElement)
  const gsfFile = requiredElement('scientific-gsf-file', HTMLInputElement)
  const enviHeader = requiredElement('scientific-envi-header', HTMLInputElement)
  const enviData = requiredElement('scientific-envi-data', HTMLInputElement)
  const openEnviButton = requiredElement('scientific-open-envi', HTMLButtonElement)
  const fitsFile = requiredElement('scientific-fits-file', HTMLInputElement)
  const mrcFile = requiredElement('scientific-mrc-file', HTMLInputElement)
  const cbfFile = requiredElement('scientific-cbf-file', HTMLInputElement)
  const fitsHduField = requiredElement('scientific-fits-hdu-field', HTMLElement)
  const fitsHdu = requiredElement('scientific-fits-hdu', HTMLSelectElement)
  const datasetField = requiredElement('scientific-dataset-field', HTMLElement)
  const dataset = requiredElement('scientific-dataset', HTMLSelectElement)
  const genericAxisControls = requiredElement('scientific-generic-axis-controls', HTMLElement)
  const genericAxisX = requiredElement('scientific-generic-axis-x', HTMLSelectElement)
  const genericAxisY = requiredElement('scientific-generic-axis-y', HTMLSelectElement)
  const genericFixedAxes = requiredElement('scientific-generic-fixed-axes', HTMLElement)
  const spectralMap = requiredElement('scientific-spectral-map', HTMLElement)
  const spectralLabel = requiredElement('scientific-spectral-label', HTMLElement)
  const spectralWindow = requiredElement('scientific-spectral-window', HTMLElement)
  const spectralReduction = requiredElement('scientific-spectral-reduction', HTMLSelectElement)
  const spectralFrom = requiredElement('scientific-spectral-from', HTMLInputElement)
  const spectralTo = requiredElement('scientific-spectral-to', HTMLInputElement)
  let spectralAxis: string | undefined
  const volumeControls = requiredElement('scientific-volume-controls', HTMLElement)
  const sliceAxis = requiredElement('scientific-slice-axis', HTMLSelectElement)
  const projection = requiredElement('scientific-projection', HTMLSelectElement)
  const sliceIndexField = requiredElement('scientific-slice-index-field', HTMLElement)
  const sliceIndex = requiredElement('scientific-slice-index', HTMLInputElement)
  const sliceIndexValue = requiredElement('scientific-slice-index-value', HTMLOutputElement)
  const dropZone = requiredElement('scientific-drop-zone', HTMLElement)
  const displayModeField = requiredElement('scientific-display-mode-field', HTMLElement)
  const displayMode = requiredElement('scientific-display-mode', HTMLSelectElement)
  const palette = requiredElement('scientific-palette', HTMLSelectElement)
  const rangeMode = requiredElement('scientific-range-mode', HTMLSelectElement)
  const percentileFields = requiredElement('scientific-percentiles', HTMLElement)
  const percentileLow = requiredElement('scientific-percentile-low', HTMLInputElement)
  const percentileHigh = requiredElement('scientific-percentile-high', HTMLInputElement)
  const explicitRange = requiredElement('scientific-explicit-range', HTMLElement)
  const rangeMin = requiredElement('scientific-range-min', HTMLInputElement)
  const rangeMax = requiredElement('scientific-range-max', HTMLInputElement)
  const scale = requiredElement('scientific-scale', HTMLSelectElement)
  const bandControls = requiredElement('scientific-band-controls', HTMLElement)
  const compositeControls = requiredElement('scientific-composite-controls', HTMLElement)
  const wavelength = requiredElement('scientific-wavelength', HTMLInputElement)
  const wavelengthValue = requiredElement('scientific-wavelength-value', HTMLOutputElement)
  const red = requiredElement('scientific-red', HTMLInputElement)
  const redValue = requiredElement('scientific-red-value', HTMLOutputElement)
  const green = requiredElement('scientific-green', HTMLInputElement)
  const greenValue = requiredElement('scientific-green-value', HTMLOutputElement)
  const blue = requiredElement('scientific-blue', HTMLInputElement)
  const blueValue = requiredElement('scientific-blue-value', HTMLOutputElement)
  const reliefControls = requiredElement('scientific-relief-controls', HTMLElement)
  const relief = requiredElement('scientific-relief', HTMLInputElement)
  const azimuth = requiredElement('scientific-azimuth', HTMLInputElement)
  const azimuthValue = requiredElement('scientific-azimuth-value', HTMLOutputElement)
  const elevation = requiredElement('scientific-elevation', HTMLInputElement)
  const elevationValue = requiredElement('scientific-elevation-value', HTMLOutputElement)
  const strength = requiredElement('scientific-strength', HTMLInputElement)
  const strengthValue = requiredElement('scientific-strength-value', HTMLOutputElement)
  const canvas = requiredElement('scientific-canvas', HTMLCanvasElement)
  const comparisonPanel = requiredElement('scientific-comparison', HTMLElement)
  const comparisonImage = requiredElement('scientific-comparison-image', HTMLCanvasElement)
  const comparisonCaption = requiredElement('scientific-comparison-caption', HTMLElement)
  const comparisonLabel = requiredElement('scientific-comparison-label', HTMLElement)
  const empty = requiredElement('scientific-empty', HTMLElement)
  const loading = requiredElement('scientific-loading', HTMLElement)
  const status = requiredElement('scientific-status', HTMLElement)
  const selection = requiredElement('scientific-selection', HTMLElement)
  const metricName = requiredElement('scientific-metric-name', HTMLElement)
  const metricDimensions = requiredElement('scientific-metric-dimensions', HTMLElement)
  const metricSamples = requiredElement('scientific-metric-samples', HTMLElement)
  const metricPhysical = requiredElement('scientific-metric-physical', HTMLElement)
  const metricDetail = requiredElement('scientific-metric-detail', HTMLElement)
  const metricNativeRange = requiredElement('scientific-metric-native-range', HTMLElement)
  const metricRange = requiredElement('scientific-metric-range', HTMLElement)
  const metricBytesLabel = requiredElement('scientific-metric-bytes-label', HTMLElement)
  const metricBytes = requiredElement('scientific-metric-bytes', HTMLElement)
  const io = requiredElement('scientific-io', HTMLElement)
  const ioCount = requiredElement('scientific-io-count', HTMLElement)
  const metricTime = requiredElement('scientific-metric-time', HTMLElement)
  const downloadPng = requiredElement('scientific-download-png', HTMLButtonElement)

  let worker: Worker | undefined
  let mode: ScientificDemoMode = 'surface'
  let opened = false
  let renderSequence = 0
  let renderTimer: number | undefined
  let openedMetadata: ScientificOpenedMetadata | undefined
  const genericFixedInputs = new Map<string, HTMLInputElement>()

  const formatBytes = (bytes: number): string =>
    bytes < 1_024
      ? `${bytes} B`
      : bytes < 1_048_576
        ? `${(bytes / 1_024).toFixed(1)} KiB`
        : `${(bytes / 1_048_576).toFixed(2)} MiB`

  const formatNumber = (value: number): string => {
    const absolute = Math.abs(value)
    return absolute !== 0 && (absolute < 0.001 || absolute >= 100_000)
      ? value.toExponential(5)
      : value.toLocaleString(undefined, { maximumSignificantDigits: 7 })
  }

  const physicalValue = (value: number, unit: string | undefined): string => {
    if (unit === 'm') return `${formatNumber(value * 1e6)} µm`
    return `${formatNumber(value)}${unit ? ` ${unit}` : ''}`
  }

  const numeric = (input: HTMLInputElement): number => Number(input.value)

  const settings = (): ScientificDemoRenderSettings => ({
    displayMode: displayMode.value === 'composite' ? 'composite' : 'band',
    palette:
      palette.value === 'grayscale' ||
      palette.value === 'magma' ||
      palette.value === 'inferno' ||
      palette.value === 'plasma'
        ? palette.value
        : 'viridis',
    rangeMode:
      rangeMode.value === 'dataset' || rangeMode.value === 'explicit'
        ? rangeMode.value
        : 'percentile',
    rangeMin: numeric(rangeMin),
    rangeMax: numeric(rangeMax),
    percentileLow: numeric(percentileLow),
    percentileHigh: numeric(percentileHigh),
    scale:
      scale.value === 'log' || scale.value === 'sqrt' || scale.value === 'asinh'
        ? scale.value
        : 'linear',
    relief: relief.checked,
    reliefAzimuth: numeric(azimuth),
    reliefElevation: numeric(elevation),
    reliefStrength: numeric(strength),
    channel: numeric(wavelength),
    red: numeric(red),
    green: numeric(green),
    blue: numeric(blue),
    z: 0,
    sliceAxis: sliceAxis.value === 'xz' || sliceAxis.value === 'yz' ? sliceAxis.value : 'xy',
    projection:
      projection.value === 'max' || projection.value === 'min' || projection.value === 'mean'
        ? projection.value
        : 'none',
    sliceIndex: numeric(sliceIndex),
    genericDisplayAxes: [genericAxisX.value, genericAxisY.value],
    ...(mode === 'generic' && detectorMap
      ? { detectorMap }
      : mode === 'generic' && viewport
        ? { viewport }
        : {}),
    ...(mode === 'generic' &&
    spectralAxis !== undefined &&
    (spectralReduction.value === 'sum' || spectralReduction.value === 'mean')
      ? {
          spectralMap: {
            spectralAxis,
            reduction: spectralReduction.value,
            from: spectralFrom.valueAsNumber,
            to: spectralTo.valueAsNumber,
          },
        }
      : {}),
    genericFixedIndices: Object.freeze(
      [...genericFixedInputs].map(([axisId, input]) =>
        Object.freeze({ axisId, index: input.valueAsNumber }),
      ),
    ),
  })

  let cropToken = 0
  const clearCrop = () => {
    cropToken++
    if (prepareCrop.disabled) worker?.postMessage({ type: 'cancel-crop' })
    prepareCrop.disabled = false
    for (const link of [cropArray, cropSidecar]) {
      if (link.hasAttribute('href')) URL.revokeObjectURL(link.href)
      link.removeAttribute('href')
    }
    cropLinks.hidden = true
    cropStatus.textContent = ''
  }
  crop.addEventListener('input', clearCrop)
  const cropRegion = (): ScientificCrop | undefined => {
    if (![cropX, cropY, cropWidth, cropHeight].every((input) => input.reportValidity())) return
    const region = {
      resolutionLevel: Number(cropLevel.value),
      x: numeric(cropX),
      y: numeric(cropY),
      width: numeric(cropWidth),
      height: numeric(cropHeight),
    }
    if (
      region.x + region.width > Number(cropWidth.max) ||
      region.y + region.height > Number(cropHeight.max)
    ) {
      cropStatus.textContent = 'The crop must fit inside the selected level.'
      return
    }
    return region
  }
  prepareCrop.addEventListener('click', () => {
    const region = cropRegion()
    if (!region) return
    clearCrop()
    prepareCrop.disabled = true
    cropStatus.textContent = 'Reading the selected samples…'
    worker?.postMessage({
      type: 'export-crop',
      token: cropToken,
      settings: settings(),
      region,
    })
  })
  const applyEvents = requiredElement('scientific-events-apply', HTMLButtonElement)
  applyEvents.addEventListener('click', () => {
    if (!fromUs.reportValidity() || !toUs.reportValidity()) return
    beginSelection()
    worker?.postMessage({
      type: 'select-events',
      fromUs: numeric(fromUs),
      toUs: numeric(toUs),
      datasetId: dataset.value,
    })
  })
  const updateSliceControl = (): void => {
    const metadata = openedMetadata
    for (const option of sliceAxis.options) {
      const value = option.value === 'xz' || option.value === 'yz' ? option.value : 'xy'
      option.disabled = metadata !== undefined && !metadata.sliceAxes.includes(value)
    }
    const selected = sliceAxis.value === 'xz' || sliceAxis.value === 'yz' ? sliceAxis.value : 'xy'
    if (metadata !== undefined && !metadata.sliceAxes.includes(selected)) {
      sliceAxis.value = 'xy'
    }
    const count =
      sliceAxis.value === 'xz'
        ? (metadata?.height ?? 1)
        : sliceAxis.value === 'yz'
          ? (metadata?.width ?? 1)
          : (metadata?.sizeZ ?? 1)
    sliceIndex.max = String(Math.max(0, count - 1))
    sliceIndex.value = String(Math.min(numeric(sliceIndex), Math.max(0, count - 1)))
    sliceIndexValue.value = `${numeric(sliceIndex) + 1} of ${count}`
    sliceIndexField.hidden = projection.value !== 'none'
  }

  const invalidateDisplay = (): void => {
    window.clearTimeout(renderTimer)
    renderSequence++
    downloadPng.disabled = true
    clearCrop()
    selection.hidden = true
    metricNativeRange.textContent = 'Not measured'
    metricRange.textContent = metricTime.textContent = 'Not rendered'
    io.hidden = true
  }

  const render = (): void => {
    if (!opened || !showAxes.hidden) return
    const current = settings()
    const map = current.spectralMap
    invalidateDisplay()
    crop.hidden = mode !== 'generic' || map !== undefined || !!current.detectorMap
    detectorActive.hidden = !current.detectorMap
    genericFixedAxes.hidden = !!current.detectorMap
    spectra.update(map ? [map.from, map.to] : undefined, current.viewport)
    loading.hidden = false
    status.textContent = 'Rendering native samples in the worker…'
    worker?.postMessage({ type: 'render', sequence: renderSequence, settings: current })
  }

  const scheduleRender = (): void => {
    if (!opened || !showAxes.hidden) return
    invalidateDisplay()
    renderTimer = window.setTimeout(render, 40)
  }

  const spectra = createSpectrumPanel(
    canvas,
    (token, region) => {
      worker?.postMessage({
        type: 'region-spectrum',
        token,
        region,
        spectralAxis,
        settings: settings(),
      })
    },
    () => worker?.postMessage({ type: 'cancel-spectrum' }),
    (from, to) => {
      spectralFrom.value = String(from)
      spectralTo.value = String(to)
      if (spectralReduction.value === 'single') spectralReduction.value = 'sum'
      spectralReduction.dispatchEvent(new Event('change'))
    },
  )

  const updateControlVisibility = (): void => {
    const hyperspectral = mode === 'hyperspectral'
    const classification = openedMetadata?.enviFileType === 'ENVI Classification'
    const fits = mode === 'fits'
    const composite = hyperspectral && !classification && displayMode.value === 'composite'
    displayModeField.hidden = !hyperspectral || classification
    bandControls.hidden = !hyperspectral || classification || composite
    compositeControls.hidden = !composite
    palette.closest('label')?.toggleAttribute('hidden', composite || classification)
    rangeMode.closest('label')?.toggleAttribute('hidden', classification)
    scale.closest('label')?.toggleAttribute('hidden', classification)
    reliefControls.hidden = mode !== 'surface'
    fitsHduField.hidden = !fits
    datasetField.hidden = (openedMetadata?.datasets.length ?? 0) < 2 || fits
    genericAxisControls.hidden = mode !== 'generic' || !openedMetadata
    // Generic images already use the explicit display axes and fixed indices.
    volumeControls.hidden = !(fits || mode === 'mrc') || (openedMetadata?.sizeZ ?? 1) < 2
    updateSliceControl()
    percentileFields.hidden = classification || rangeMode.value !== 'percentile'
    explicitRange.hidden = classification || rangeMode.value !== 'explicit'
  }

  const beginSelection = (): void => {
    invalidateDisplay()
    opened = false
    dataset.disabled = fitsHdu.disabled = applyEvents.disabled = true
    crop.hidden = true
    comparisonPanel.hidden = comparisonCaption.hidden = canvas.hidden = true
    spectra.enable(false)
    loading.hidden = false
    status.dataset.error = 'false'
    status.textContent = 'Opening scientific data…'
  }

  const resetDocument = (): void => {
    if (worker) {
      worker.onmessage = null
      worker.terminate()
      worker = undefined
    }
    beginSelection()
    detectorMap = undefined
    showAxes.hidden = true
    events.hidden = true
    openedMetadata = undefined
    dataset.replaceChildren()
    fitsHdu.replaceChildren()
    for (const metric of [
      metricName,
      metricDimensions,
      metricSamples,
      metricPhysical,
      metricDetail,
      metricBytes,
    ])
      metric.textContent = 'Not loaded'
    updateControlVisibility()
  }

  // A worker owns one document. Termination also cancels probes and pending
  // reads from the previous file, even before its metadata has arrived.
  const beginOpen = (): Worker => {
    resetDocument()
    empty.hidden = true
    worker = new Worker(new URL('./scientific-worker-entry.ts', import.meta.url), {
      type: 'module',
    })
    worker.onmessage = receiveMessage
    return worker
  }

  const setMode = (next: ScientificDemoMode): void => {
    mode = next
    resetDocument()
    modeGeneric.setAttribute('aria-selected', String(next === 'generic'))
    modeSurface.setAttribute('aria-selected', String(next === 'surface'))
    modeHyperspectral.setAttribute('aria-selected', String(next === 'hyperspectral'))
    modeFits.setAttribute('aria-selected', String(next === 'fits'))
    modeMrc.setAttribute('aria-selected', String(next === 'mrc'))
    modeCbf.setAttribute('aria-selected', String(next === 'cbf'))
    genericSource.hidden = next !== 'generic'
    surfaceSource.hidden = next !== 'surface'
    enviSource.hidden = next !== 'hyperspectral'
    fitsSource.hidden = next !== 'fits'
    mrcSource.hidden = next !== 'mrc'
    cbfSource.hidden = next !== 'cbf'
    empty.hidden = false
    loading.hidden = true
    status.textContent =
      next === 'generic'
        ? 'Choose local files, a primary file, and optional explicit reader.'
        : next === 'surface'
          ? 'Load a GSF surface.'
          : next === 'hyperspectral'
            ? 'Load a paired ENVI header and binary raster.'
            : next === 'fits'
              ? 'Load a FITS image array.'
              : next === 'mrc'
                ? 'Load an MRC2014 or CCP4 volume.'
                : 'Load a CBF or imgCIF detector frame.'
  }

  const fetchBytes = async (url: string): Promise<ArrayBuffer> => {
    const response = await fetch(url)
    if (!response.ok) throw new Error(`Demo data request failed with HTTP ${response.status}`)
    return response.arrayBuffer()
  }

  const loadSurfaceSample = async (target: Worker): Promise<void> => {
    const data = await fetchBytes('../demo-data/scientific/synthetic-afm.gsf')
    target.postMessage({ type: 'open-gsf', name: 'synthetic-afm.gsf', data }, [data])
  }

  const loadEnviSample = async (target: Worker): Promise<void> => {
    const [header, data] = await Promise.all([
      fetchBytes('../demo-data/scientific/synthetic-hyperspectral.hdr'),
      fetchBytes('../demo-data/scientific/synthetic-hyperspectral.bin'),
    ])
    target.postMessage(
      {
        type: 'open-envi',
        headerName: 'synthetic-hyperspectral.hdr',
        dataName: 'synthetic-hyperspectral.bin',
        header,
        data,
      },
      [header, data],
    )
  }

  const loadFitsSample = async (target: Worker): Promise<void> => {
    const data = await fetchBytes('../demo-data/scientific/synthetic-cube.fits')
    target.postMessage({ type: 'open-fits', name: 'synthetic-cube.fits', data }, [data])
  }

  const loadClassificationSample = async (target: Worker): Promise<void> => {
    const [header, data] = await Promise.all([
      fetchBytes('../demo-data/scientific/synthetic-classification.hdr'),
      fetchBytes('../demo-data/scientific/synthetic-classification.dat'),
    ])
    target.postMessage(
      {
        type: 'open-envi',
        headerName: 'synthetic-classification.hdr',
        dataName: 'synthetic-classification.dat',
        header,
        data,
      },
      [header, data],
    )
  }

  const openLocalGsf = (file: File): void => {
    beginOpen().postMessage({ type: 'open-gsf', name: file.name, data: file })
  }

  const openLocalEnvi = (headerFile: File, dataFile: File): void => {
    beginOpen().postMessage({
      type: 'open-envi',
      headerName: headerFile.name,
      dataName: dataFile.name,
      header: headerFile,
      data: dataFile,
    })
  }

  const openLocalFits = (file: File): void => {
    beginOpen().postMessage({ type: 'open-fits', name: file.name, data: file })
  }

  const openLocalMrc = (file: File): void => {
    beginOpen().postMessage({ type: 'open-mrc', name: file.name, data: file })
  }

  const openLocalCbf = (file: File): void => {
    beginOpen().postMessage({ type: 'open-cbf', name: file.name, data: file })
  }

  const spectralOutput = (channel: number): string => {
    const center = openedMetadata?.channelCenters?.[channel]
    return `Band ${channel + 1} of ${openedMetadata?.bands ?? 1}${center == null ? '' : ` · ${center} ${openedMetadata?.wavelengthUnit ?? ''}`}`.trim()
  }

  const updateSpectralOutputs = (): void => {
    wavelengthValue.value = spectralOutput(numeric(wavelength))
    redValue.value = spectralOutput(numeric(red))
    greenValue.value = spectralOutput(numeric(green))
    blueValue.value = spectralOutput(numeric(blue))
  }

  const setSpectralSliders = (metadata: ScientificOpenedMetadata): void => {
    for (const control of [wavelength, red, green, blue]) {
      control.min = '0'
      control.max = String(Math.max(0, metadata.bands - 1))
      control.step = '1'
    }
    wavelength.value = String(Math.floor(metadata.bands / 2))
    red.value = String(Math.min(metadata.bands - 1, Math.floor(metadata.bands * 0.65)))
    green.value = String(Math.min(metadata.bands - 1, Math.floor(metadata.bands * 0.4)))
    blue.value = String(Math.min(metadata.bands - 1, Math.floor(metadata.bands * 0.15)))
    updateSpectralOutputs()
  }

  const replaceAxisOptions = (
    select: HTMLSelectElement,
    ids: readonly string[],
    metadata: ScientificOpenedMetadata,
    selectedId = select.value,
  ): void => {
    select.replaceChildren(
      ...ids.map((id) => {
        const axis = metadata.axes.find((entry) => entry.id === id)
        const option = document.createElement('option')
        option.value = id
        option.textContent = `${axis?.name ?? id} · ${axis?.kind ?? 'other'} · ${axis?.length ?? 0}`
        option.selected = id === selectedId
        return option
      }),
    )
  }

  let cropLevels: { level: number; width: number; height: number }[] = []
  const fitsPreview = (width: number, height: number) =>
    width <= 16384 && height <= 16384 && width * height <= (openedMetadata?.previewPixelLimit ?? 0)
  const updateCropBounds = () => {
    const level = cropLevels[cropLevel.selectedIndex]
    if (!level) return
    const { width, height } = level
    cropX.value = cropY.value = '0'
    cropX.max = String(width - 1)
    cropY.max = String(height - 1)
    cropWidth.max = String(width)
    cropHeight.max = String(height)
    const bounded = !previewActions.hidden && !fitsPreview(width, height)
    cropWidth.value = String(bounded ? Math.min(1024, width) : width)
    cropHeight.value = String(bounded ? Math.min(1024, height) : height)
  }
  const resetViewport = () => {
    const best = previewActions.hidden
      ? 0
      : cropLevels.findIndex(({ width, height }) => fitsPreview(width, height))
    cropLevel.selectedIndex = Math.max(0, best)
    updateCropBounds()
    viewport = best === 0 ? undefined : cropRegion()
  }
  cropLevel.addEventListener('change', updateCropBounds)
  previewCrop.addEventListener('click', () => {
    const region = cropRegion()
    if (!region) return
    if (!fitsPreview(region.width, region.height)) {
      cropStatus.textContent = `Choose a smaller crop. Previews allow up to ${openedMetadata?.previewPixelLimit.toLocaleString()} pixels and 16,384 per side.`
      return
    }
    viewport = region
    render()
  })
  resetCrop.addEventListener('click', () => {
    resetViewport()
    render()
  })
  for (const reduction of ['sum', 'mean'] as const) {
    requiredElement(`detector-${reduction}`, HTMLButtonElement).addEventListener('click', () => {
      const region = cropRegion()
      if (!scanAxes || !region) return
      const { x, y, width, height } = region
      detectorMap = {
        x,
        y,
        width,
        height,
        detectorAxes: [genericAxisX.value, genericAxisY.value],
        scanAxes,
        reduction,
      }
      render()
    })
  }
  const showPattern = () => {
    detectorMap = undefined
    viewport = undefined
    render()
  }
  requiredElement('detector-back', HTMLButtonElement).addEventListener('click', showPattern)
  canvas.addEventListener('click', (event) => {
    if (!detectorMap || !loading.hidden || status.dataset.error === 'true') return
    const point = imagePoint(canvas, event, false)
    if (!point) return
    const [x, y] = detectorMap.scanAxes
    const column = genericFixedInputs.get(x)
    const row = genericFixedInputs.get(y)
    if (!column || !row) return
    column.value = String(point[0])
    row.value = String(point[1])
    showPattern()
  })

  const rebuildGenericFixedAxes = (metadata: ScientificOpenedMetadata): void => {
    const x = metadata.axes.find(({ id }) => id === genericAxisX.value)
    const y = metadata.axes.find(({ id }) => id === genericAxisY.value)
    if (x && y) {
      metricDimensions.textContent = `${x.length} × ${y.length}`
    }
    genericFixedInputs.clear()
    const controls = metadata.axes
      .filter(({ id }) => id !== genericAxisX.value && id !== genericAxisY.value)
      .map((axis) => {
        const label = document.createElement('label')
        label.textContent = `${axis.name} index (0 to ${axis.length - 1})`
        const input = document.createElement('input')
        input.type = 'number'
        input.min = '0'
        input.max = String(axis.length - 1)
        input.step = '1'
        input.value = '0'
        input.addEventListener('input', () => {
          if (axis.id !== spectralAxis) spectra.clear()
          scheduleRender()
        })
        genericFixedInputs.set(axis.id, input)
        label.append(input)
        return label
      })
    genericFixedAxes.replaceChildren(...controls)
    detectorMap = undefined
    scanAxes = undefined
    if (
      x?.id === 'kx' &&
      y?.id === 'ky' &&
      genericFixedInputs.has('scanX') &&
      genericFixedInputs.has('scanY')
    )
      scanAxes = ['scanX', 'scanY']
    if (metadata.readerId === 'purejsimage/h5oina' && x?.id === 'patternX' && y?.id === 'patternY')
      scanAxes = ['x', 'y']
    detectorControls.hidden = !scanAxes
    const spectral = metadata.axes.find(
      (axis) => axis.spectralWindow && genericFixedInputs.has(axis.id),
    )
    spectralAxis = spectral?.id
    // A pyramid level must preserve the indices of every fixed axis in this view.
    previewActions.hidden = !metadata.previewPixelLimit
    cropLevels = []
    for (const { level, axisLengths } of metadata.levels) {
      const width = axisLengths.find((item) => item.axisId === x?.id)?.length
      const height = axisLengths.find((item) => item.axisId === y?.id)?.length
      if (!width || !height) continue
      if (
        axisLengths.some(
          ({ axisId, length }) =>
            genericFixedInputs.has(axisId) &&
            metadata.axes.find((axis) => axis.id === axisId)?.length !== length,
        )
      )
        continue
      cropLevels.push({ level, width, height })
    }
    cropLevel.replaceChildren(
      ...cropLevels.map(
        ({ level, width, height }) =>
          new Option(`Level ${level} · ${width} × ${height}`, String(level)),
      ),
    )
    levelField.hidden = cropLevels.length < 2
    resetViewport()
    spectra.enable(spectral !== undefined)
    spectralReduction.value = 'single'
    spectralMap.hidden = !spectral
    spectralWindow.hidden = true
    if (spectral?.spectralWindow) {
      spectralLabel.textContent = `${spectral.name} map${spectral.unit ? ` (${spectral.unit})` : ''}`
      spectralFrom.value = String(spectral.spectralWindow[0])
      spectralTo.value = String(spectral.spectralWindow[1])
    }
  }

  const rebuildGenericAxisY = (metadata: ScientificOpenedMetadata, selectedId?: string): void => {
    const vertical = metadata.displayAxisPairs
      .filter(([horizontal]) => horizontal === genericAxisX.value)
      .map(([, axisId]) => axisId)
    replaceAxisOptions(genericAxisY, vertical, metadata, selectedId)
    rebuildGenericFixedAxes(metadata)
  }

  const setGenericAxes = (metadata: ScientificOpenedMetadata): void => {
    const horizontal = [...new Set(metadata.displayAxisPairs.map(([axisId]) => axisId))]
    const preferred = metadata.displayAxisPairs[0]
    replaceAxisOptions(genericAxisX, horizontal, metadata, preferred?.[0])
    rebuildGenericAxisY(metadata, preferred?.[1])
  }

  const showOpened = (metadata: ScientificOpenedMetadata): void => {
    dataset.disabled = fitsHdu.disabled = applyEvents.disabled = false
    comparisonPanel.hidden = comparisonCaption.hidden = true
    comparisonImage.width = comparisonImage.height = 0
    opened = true
    mode = metadata.mode
    openedMetadata = metadata
    events.hidden = !metadata.events
    if (metadata.events) {
      const interval = metadata.events
      fromUs.value = String(interval.fromUs)
      toUs.value = String(interval.toUs)
      recording.textContent = `Recorded ${interval.firstUs}–${interval.lastUs} µs. Both endpoints count. Changing the interval reuses the initial file scan.`
    }
    selection.textContent = ''
    selection.hidden = true
    if (metadata.mode === 'generic') setGenericAxes(metadata)
    else spectra.enable(false)
    dataset.replaceChildren(
      ...metadata.datasets.map((entry) => {
        const option = document.createElement('option')
        option.value = entry.id
        option.disabled = !entry.canOpenRaster
        option.textContent = entry.canOpenRaster ? entry.name : `${entry.name} (series only)`
        option.selected = entry.id === metadata.datasetId
        return option
      }),
    )
    updateControlVisibility()
    metricName.textContent = metadata.title ? `${metadata.title} · ${metadata.name}` : metadata.name
    if (metadata.mode !== 'generic') {
      metricDimensions.textContent = `${metadata.width} × ${metadata.height}${(metadata.mode === 'fits' || metadata.mode === 'mrc') && (metadata.sizeZ ?? 1) > 1 ? ` × ${metadata.sizeZ}` : metadata.bands > 1 ? ` × ${metadata.bands}` : ''}`
    }
    metricSamples.textContent = `${metadata.sampleType}${metadata.valueUnit ? ` · ${metadata.valueUnit}` : ''}`
    metricNativeRange.textContent =
      metadata.dataMin === undefined || metadata.dataMax === undefined
        ? 'Not measured'
        : `${formatNumber(metadata.dataMin)} – ${formatNumber(metadata.dataMax)}`
    metricBytes.textContent = formatBytes(metadata.sourceBytes)
    metricBytesLabel.textContent = 'Source size'
    io.hidden = true
    rangeMin.value = String(metadata.dataMin ?? 0)
    rangeMax.value = String(metadata.dataMax ?? 1)
    if (metadata.mode === 'surface') {
      metricPhysical.textContent =
        metadata.physicalWidth === undefined || metadata.physicalHeight === undefined
          ? 'Not declared'
          : `${physicalValue(metadata.physicalWidth, metadata.physicalUnit)} × ${physicalValue(metadata.physicalHeight, metadata.physicalUnit)}`
      metricDetail.textContent =
        metadata.pixelSizeX === undefined || metadata.pixelSizeY === undefined
          ? 'Not declared'
          : `${physicalValue(metadata.pixelSizeX, metadata.physicalUnit)} × ${physicalValue(metadata.pixelSizeY, metadata.physicalUnit)} / pixel`
    } else if (metadata.mode === 'hyperspectral') {
      if (metadata.enviFileType === 'ENVI Classification') {
        metricPhysical.textContent = 'Categorical class map'
        metricDetail.textContent = `${metadata.classificationClasses ?? 0} declared classes`
      } else {
        metricPhysical.textContent =
          metadata.wavelengthMin === undefined || metadata.wavelengthMax === undefined
            ? 'No spectral axis'
            : `${metadata.wavelengthMin}–${metadata.wavelengthMax} ${metadata.wavelengthUnit ?? ''}`.trim()
        metricDetail.textContent = `${metadata.bands} spectral bands`
        setSpectralSliders(metadata)
      }
    } else if (metadata.mode === 'fits') {
      metricPhysical.textContent = `HDU ${metadata.fitsHdu ?? 0} · ${metadata.fitsPrimary ? 'Primary' : 'IMAGE extension'}`
      metricDetail.textContent = `BITPIX ${metadata.bitpix} · BSCALE ${metadata.bscale} · BZERO ${metadata.bzero}${metadata.blank === undefined ? '' : ` · BLANK ${metadata.blank}`}`
      fitsHdu.replaceChildren(
        ...(metadata.fitsHdus ?? []).map((hdu) => {
          const option = document.createElement('option')
          option.value = String(hdu.index)
          option.textContent = hdu.label
          option.disabled = !hdu.canOpenRaster
          option.selected = hdu.index === metadata.fitsHdu
          return option
        }),
      )
      sliceIndex.value = '0'
      updateSliceControl()
    } else if (metadata.mode === 'mrc') {
      metricPhysical.textContent =
        metadata.pixelSizeX === undefined || metadata.pixelSizeY === undefined
          ? 'Voxel spacing not declared'
          : `${physicalValue(metadata.pixelSizeX, metadata.physicalUnit)} × ${physicalValue(metadata.pixelSizeY, metadata.physicalUnit)}`
      metricDetail.textContent = `MRC MODE ${metadata.mrcMode} · ${metadata.byteOrder}`
      sliceIndex.value = '0'
      updateSliceControl()
    } else if (metadata.mode === 'cbf') {
      metricPhysical.textContent = metadata.detectorName ?? 'Detector not declared'
      metricDetail.textContent =
        [
          metadata.exposureTimeSeconds === undefined
            ? undefined
            : `${formatNumber(metadata.exposureTimeSeconds)} s exposure`,
          metadata.wavelengthAngstroms === undefined
            ? undefined
            : `${formatNumber(metadata.wavelengthAngstroms)} Å wavelength`,
        ]
          .filter((value): value is string => value !== undefined)
          .join(' · ') || 'Native detector counts'
    } else {
      metricPhysical.textContent = `${metadata.readerFormat} · ${metadata.readerId}`
      metricDetail.textContent = metadata.axes
        .map(
          (entry) =>
            `${entry.name}: ${entry.length}${entry.unit === undefined ? '' : ` ${entry.unit}`}`,
        )
        .join(' · ')
    }
    showAxes.hidden = metadata.readerId !== 'purejsimage/zarr'
    if (!showAxes.hidden) {
      clearCrop()
      crop.hidden = loading.hidden = true
      canvas.width = canvas.height = 0
      downloadPng.disabled = true
      status.textContent =
        'Choose the axes and fixed indices for this array, then select Show selected axes.'
      return
    }
    status.textContent = 'Metadata parsed. Rendering display pixels…'
    render()
  }

  const receiveMessage = (event: MessageEvent<ScientificWorkerResponse>): void => {
    if (event.currentTarget !== worker || !isDedicatedWorkerMessage(event)) return
    const response = event.data
    if ('sequence' in response && response.sequence !== renderSequence) return
    if (response.type === 'crop' || response.type === 'crop-error') {
      if (response.token !== cropToken) return
      prepareCrop.disabled = false
      if (response.type === 'crop-error') {
        cropStatus.textContent = response.message
        return
      }
      cropArray.href = URL.createObjectURL(new Blob([response.npy], { type: 'application/x-npy' }))
      cropSidecar.href = URL.createObjectURL(
        new Blob([response.sidecar], { type: 'application/json' }),
      )
      cropLinks.hidden = false
      cropStatus.textContent = `Ready. Save both files to keep coordinates with the ${formatBytes(response.npy.byteLength)} array.`
      return
    }
    if (response.type === 'spectrum' || response.type === 'spectrum-error') {
      spectra.receive(response)
      return
    }
    if (response.type === 'opening') {
      clearCrop()
      crop.hidden = true
      spectra.clear()
      loading.hidden = false
      status.textContent = response.message
      return
    }
    if (response.type === 'opened') {
      showOpened(response.metadata)
      return
    }
    if (response.type === 'error') {
      if (!opened && openedMetadata) {
        // A rejected switch leaves the previous dataset active in the worker.
        dataset.disabled = fitsHdu.disabled = applyEvents.disabled = false
        dataset.value = openedMetadata.datasetId
        fitsHdu.value = String(openedMetadata.fitsHdu ?? 0)
        if (openedMetadata.events) {
          fromUs.value = String(openedMetadata.events.fromUs)
          toUs.value = String(openedMetadata.events.toUs)
        }
        spectra.enable(mode === 'generic' && spectralAxis !== undefined)
        opened = true
      }
      canvas.hidden = comparisonPanel.hidden = comparisonCaption.hidden = true
      downloadPng.disabled = true
      loading.hidden = true
      status.textContent = response.message
      status.dataset.error = 'true'
      return
    }
    if (response.type === 'png') {
      const url = URL.createObjectURL(new Blob([response.data], { type: 'image/png' }))
      const link = document.createElement('a')
      link.href = url
      link.download = 'purejsimage-scientific-display.png'
      link.click()
      URL.revokeObjectURL(url)
      status.textContent = 'Downloaded the current display rendering as PNG.'
      return
    }
    if (response.type === 'hide-comparison') {
      comparisonImage.width = comparisonImage.height = 0
      comparisonPanel.hidden = comparisonCaption.hidden = true
      return
    }
    if (response.type === 'comparison') {
      comparisonImage.width = response.width
      comparisonImage.height = response.height
      comparisonImage
        .getContext('2d')
        ?.putImageData(new ImageData(response.pixels, response.width, response.height), 0, 0)
      comparisonLabel.textContent = response.label
      comparisonCaption.replaceChildren(comparisonLabel, ' ', response.caption)
      comparisonPanel.hidden = comparisonCaption.hidden = canvas.hidden
      return
    }
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Scientific explorer canvas context is unavailable')
    canvas.width = response.width
    canvas.height = response.height
    context.putImageData(new ImageData(response.pixels, response.width, response.height), 0, 0)
    canvas.hidden = false
    // A camera image belongs to the dataset and can be reused after a range error.
    comparisonPanel.hidden = comparisonCaption.hidden = comparisonImage.width === 0
    empty.hidden = true
    loading.hidden = true
    status.dataset.error = 'false'
    downloadPng.disabled = false
    status.textContent = 'Rendered locally from native numeric samples.'
    metricRange.textContent = response.rangeLabel
    if (mode === 'generic') metricDimensions.textContent = `${response.width} × ${response.height}`
    if (response.nativeRangeLabel !== undefined)
      metricNativeRange.textContent = response.nativeRangeLabel
    io.hidden = !response.fileReads
    if (response.fileReads) {
      const { bytes, count } = response.fileReads
      ioCount.textContent = `${formatBytes(bytes)} · ${count.toLocaleString()} reads`
      ioCount.title = `${bytes} bytes returned by selected files since opening, including repeated reads.`
    }
    metricTime.textContent = `${response.renderMilliseconds.toFixed(1)} ms`
    selection.hidden = response.selectionLabel === undefined
    selection.textContent = response.selectionLabel ?? ''
  }

  modeGeneric.addEventListener('click', () => setMode('generic'))
  modeSurface.addEventListener('click', () => setMode('surface'))
  modeHyperspectral.addEventListener('click', () => setMode('hyperspectral'))
  modeFits.addEventListener('click', () => setMode('fits'))
  modeMrc.addEventListener('click', () => setMode('mrc'))
  modeCbf.addEventListener('click', () => setMode('cbf'))
  const loadSample = (load: (target: Worker) => Promise<void>): void => {
    const target = beginOpen()
    void load(target).catch((cause: unknown) => {
      if (target !== worker) return
      loading.hidden = true
      status.dataset.error = 'true'
      status.textContent = cause instanceof Error ? cause.message : 'Could not load sample'
    })
  }
  surfaceSample.addEventListener('click', () => loadSample(loadSurfaceSample))
  enviSample.addEventListener('click', () => loadSample(loadEnviSample))
  classificationSample.addEventListener('click', () => loadSample(loadClassificationSample))
  fitsSample.addEventListener('click', () => loadSample(loadFitsSample))
  gsfFile.addEventListener('change', () => {
    const file = gsfFile.files?.[0]
    if (file) openLocalGsf(file)
  })
  const updateEnviButton = (): void => {
    openEnviButton.disabled = !enviHeader.files?.[0] || !enviData.files?.[0]
  }
  enviHeader.addEventListener('change', updateEnviButton)
  enviData.addEventListener('change', updateEnviButton)
  openEnviButton.addEventListener('click', () => {
    const header = enviHeader.files?.[0]
    const data = enviData.files?.[0]
    if (header && data) openLocalEnvi(header, data)
  })
  fitsFile.addEventListener('change', () => {
    const file = fitsFile.files?.[0]
    if (file) openLocalFits(file)
  })
  mrcFile.addEventListener('change', () => {
    const file = mrcFile.files?.[0]
    if (file) openLocalMrc(file)
  })
  cbfFile.addEventListener('change', () => {
    const file = cbfFile.files?.[0]
    if (file) openLocalCbf(file)
  })
  let selectedFiles: File[] = []
  let selectedPaths: string[] = []
  const updateGenericFiles = (input: HTMLInputElement): void => {
    const folder = input !== genericFiles
    if (input !== zarrMetadata) zarrMetadata.value = ''
    if (folder) genericFiles.value = ''
    else genericFolder.value = ''
    selectedFiles = Array.from((folder ? genericFolder : genericFiles).files ?? [])
    selectedPaths = selectedFiles.map((file) =>
      file.webkitRelativePath
        ? file.webkitRelativePath.slice(file.webkitRelativePath.indexOf('/') + 1)
        : file.name,
    )
    // Keep the list usable when a store contains thousands of identically named chunks.
    const metadata =
      /^(?:attributes\.json|info|zarr\.json|\.zgroup|\.zarray|manifest\.safe|[^/]+\.mrxs)$/iu
    // WebKit omits dotfiles from webkitdirectory. Keep the chunks when the
    // user supplies the root array metadata with the ordinary file picker.
    missingZarr.hidden =
      !folder || !selectedFiles.length || selectedPaths.some((path) => metadata.test(path))
    if (!missingZarr.hidden) {
      for (const file of Array.from(zarrMetadata.files ?? [])) {
        if (
          (file.name === '.zarray' || file.name === '.zattrs') &&
          !selectedPaths.includes(file.name)
        ) {
          selectedFiles.push(file)
          selectedPaths.push(file.name)
        }
      }
    }
    const store = folder && selectedPaths.some((path) => metadata.test(path))
    const options = document.createDocumentFragment()
    selectedPaths.forEach((path, index) => {
      if (store && !metadata.test(path)) return
      const option = document.createElement('option')
      option.value = String(index)
      option.textContent = path
      options.append(option)
    })
    genericPrimary.replaceChildren(options)
    genericPrimary.disabled = selectedFiles.length === 0
    openGeneric.disabled = selectedFiles.length === 0
  }
  for (const input of [genericFiles, genericFolder, zarrMetadata])
    input.addEventListener('change', () => updateGenericFiles(input))
  openGeneric.addEventListener('click', () => {
    if (selectedFiles.length === 0) return
    beginOpen().postMessage({
      type: 'open-generic',
      primaryIndex: Number(genericPrimary.value),
      files: selectedFiles,
      paths: selectedPaths,
      ...(genericReader.value.length === 0 ? {} : { readerId: genericReader.value }),
    })
  })
  dataset.addEventListener('change', () => {
    beginSelection()
    worker?.postMessage({ type: 'select-dataset', id: dataset.value })
  })
  showAxes.addEventListener('click', () => {
    showAxes.hidden = true
    render()
  })
  genericAxisX.addEventListener('change', () => {
    if (openedMetadata?.mode !== 'generic') return
    rebuildGenericAxisY(openedMetadata)
    scheduleRender()
  })
  genericAxisY.addEventListener('change', () => {
    if (openedMetadata?.mode !== 'generic') return
    rebuildGenericFixedAxes(openedMetadata)
    scheduleRender()
  })
  spectralReduction.addEventListener('change', () => {
    if (spectralAxis === undefined) return
    const indexLabel = genericFixedInputs.get(spectralAxis)?.parentElement
    spectralWindow.hidden = spectralReduction.value === 'single'
    if (indexLabel) indexLabel.hidden = !spectralWindow.hidden
    scheduleRender()
  })
  spectralFrom.addEventListener('change', scheduleRender)
  spectralTo.addEventListener('change', scheduleRender)
  fitsHdu.addEventListener('change', () => {
    beginSelection()
    worker?.postMessage({ type: 'select-fits-hdu', index: Number(fitsHdu.value) })
  })
  downloadPng.addEventListener('click', () => worker?.postMessage({ type: 'download-png' }))

  for (const control of [
    displayMode,
    palette,
    rangeMode,
    percentileLow,
    percentileHigh,
    rangeMin,
    rangeMax,
    scale,
    relief,
    azimuth,
    elevation,
    strength,
    wavelength,
    red,
    green,
    blue,
    sliceAxis,
    projection,
    sliceIndex,
  ]) {
    control.addEventListener('input', () => {
      updateSpectralOutputs()
      updateSliceControl()
      azimuthValue.value = `${azimuth.value}°`
      elevationValue.value = `${elevation.value}°`
      strengthValue.value = strength.value
      updateControlVisibility()
      scheduleRender()
    })
  }

  dropZone.addEventListener('dragover', (event) => {
    event.preventDefault()
    dropZone.classList.add('dragging')
  })
  dropZone.addEventListener('dragleave', () => dropZone.classList.remove('dragging'))
  dropZone.addEventListener('drop', (event) => {
    event.preventDefault()
    dropZone.classList.remove('dragging')
    const files = Array.from(event.dataTransfer?.files ?? [])
    const header = files.find((file) => /\.hdr(?:\.txt)?$/i.test(file.name))
    const gsf = files.find((file) => file.name.toLowerCase().endsWith('.gsf'))
    const fits = files.find((file) => /\.(?:fits?|fts)$/i.test(file.name))
    const mrc = files.find((file) => /\.(?:mrc|map|ccp4)$/i.test(file.name))
    const cbf = files.find((file) => /\.(?:cbf|img)$/i.test(file.name))
    if (gsf) {
      setMode('surface')
      openLocalGsf(gsf)
      return
    }
    if (fits) {
      setMode('fits')
      openLocalFits(fits)
      return
    }
    if (mrc) {
      setMode('mrc')
      openLocalMrc(mrc)
      return
    }
    if (cbf) {
      setMode('cbf')
      openLocalCbf(cbf)
      return
    }
    const data = files.find((file) => file !== header)
    if (header && data) {
      setMode('hyperspectral')
      openLocalEnvi(header, data)
      return
    }
    if (files.length > 0) {
      setMode('generic')
      beginOpen().postMessage({ type: 'open-generic', primaryIndex: 0, files })
      return
    }
    status.textContent = 'Drop at least one local scientific file.'
  })

  setMode('surface')
  loadSample(loadSurfaceSample)
}
