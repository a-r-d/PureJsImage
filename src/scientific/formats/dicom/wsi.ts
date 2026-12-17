import { throwIfAborted } from '../../../abort.ts'
import { decodeJpeg } from '../../../codecs/jpeg-decoder-entry.ts'
import { invalidInput, limitExceeded } from '../../../errors.ts'
import { type ImageSource, MemorySource, readExactly } from '../../../source.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificAxisDescriptor,
  type ScientificDataset,
} from '../../dataset.ts'
import type { ScientificOpenContext, ScientificReaderDescriptor } from '../../reader.ts'
import { singleDatasetDocument } from '../../readers/shared.ts'
import { jpegLimits, requireDicomJpegCodestream } from './codestream.ts'
import { dicomTag } from './constants.ts'
import { findDicomElement } from './elements.ts'
import {
  indexDicomEncapsulatedFrames,
  readDicomEncapsulatedFrameBytes,
} from './encapsulated-pixel.ts'
import type { DicomLimits } from './limits.ts'
import type { DicomParsedPart10 } from './parser.ts'
import { describeWsi } from './wsi-layout.ts'

type Slide = ReturnType<typeof describeWsi>

const slideAxes = (slide: Slide, resourceId: string): ScientificAxisDescriptor[] => {
  const { pixelSpacingMm, wsi } = slide.metadata
  const calibration = {
    kind: 'embedded',
    resourceId,
    locator: 'dicom:(5200,9229)/(0028,9110)/(0028,0030)',
  } as const
  const z: ScientificAxisDescriptor =
    wsi.zStepMm === null
      ? {
          id: 'z',
          name: 'Focal plane',
          kind: 'index',
          length: slide.focalPlanes,
          coordinates: { type: 'index' },
        }
      : {
          id: 'z',
          name: 'Focal plane',
          kind: 'space',
          length: slide.focalPlanes,
          unit: 'mm',
          coordinates: {
            type: 'linear',
            origin: (wsi.origin.zMicrometers ?? 0) / 1000,
            step: wsi.zStepMm,
          },
          calibration: {
            kind: 'embedded',
            resourceId,
            locator: 'dicom:(5200,9229)/(0028,9110)/(0018,0088)',
          },
        }
  return [
    {
      id: 'optical-path',
      name: 'Optical path',
      kind: 'channel',
      length: slide.paths.length,
      coordinates: { type: 'labels', values: slide.paths.map((p) => p.id) },
    },
    z,
    {
      id: 'y',
      name: 'Slide row',
      kind: 'space',
      unit: 'mm',
      length: slide.height,
      coordinates: { type: 'linear', origin: 0, step: pixelSpacingMm.row },
      calibration,
    },
    {
      id: 'x',
      name: 'Slide column',
      kind: 'space',
      unit: 'mm',
      length: slide.width,
      coordinates: { type: 'linear', origin: 0, step: pixelSpacingMm.column },
      calibration,
    },
  ]
}

interface TileRegion {
  frame: number
  x: number
  y: number
  width: number
  height: number
  output: Uint8Array
  offset: number
  stride: number
  signal?: AbortSignal
}

const nativeTile = async (source: ImageSource, base: number, slide: Slide, region: TileRegion) => {
  const { frame, x, y, width, height, output, offset, stride } = region
  const start = base + frame * slide.frameBytes + (y * slide.columns + x) * 3
  const bytes = width * 3
  const rows = width === slide.columns ? height : 1
  const options = region.signal ? { signal: region.signal } : {}
  for (let row = 0; row < height; row += rows) {
    throwIfAborted(region.signal)
    const span = await readExactly(source, start + row * slide.columns * 3, bytes * rows, options)
    if (rows === 1 || stride === bytes) output.set(span, offset + row * stride)
    else
      for (let i = 0; i < rows; i++)
        output.set(span.subarray(i * bytes, (i + 1) * bytes), offset + i * stride)
  }
}

const jpegTile = async (
  encoded: Uint8Array,
  slide: Slide,
  region: TileRegion,
  limits: DicomLimits,
) => {
  const { codestream } = requireDicomJpegCodestream(encoded, {
    sofMarker: 0xc0,
    label: 'DICOM WSI JPEG Baseline',
    columns: slide.columns,
    rows: slide.rows,
    precision: 8,
    componentCount: 3,
  })
  const { x, y, width, height, output, stride, offset, signal } = region
  const decoder = await decodeJpeg(new MemorySource(codestream), jpegLimits(limits), {
    preserveIcc: true,
    ...(signal ? { signal } : {}),
  })
  if (decoder.pixelFormat !== 'rgb8') throw invalidInput('DICOM WSI JPEG did not decode to RGB')
  let rows = 0
  for await (const block of decoder.decode({ x, y, width, height })) {
    throwIfAborted(signal)
    if (block.x !== 0 || block.y !== rows || block.width !== width || rows + block.height > height)
      throw invalidInput('Invalid DICOM WSI JPEG region')
    for (let i = 0; i < block.height; i++) {
      const start = i * block.stride
      output.set(block.data.subarray(start, start + width * 3), offset + (rows + i) * stride)
    }
    rows += block.height
  }
  if (rows !== height) throw invalidInput('Incomplete DICOM WSI JPEG region')
}

const tileReader = async (
  context: ScientificOpenContext,
  parsed: DicomParsedPart10,
  slide: Slide,
  limits: DicomLimits,
) => {
  const { pixelData, dataset } = parsed
  if (!pixelData || pixelData.encapsulated !== slide.jpeg)
    throw invalidInput('Missing or inconsistent DICOM WSI Pixel Data')
  const { source } = context.primary
  if (!slide.jpeg) {
    const length = slide.frameBytes * slide.numberOfFrames
    if (!Number.isSafeInteger(length) || pixelData.valueLength !== length + (length % 2))
      throw invalidInput('DICOM WSI native payload length disagrees with its frames')
    if (
      findDicomElement(dataset.elements, dicomTag.extendedOffsetTable) ||
      findDicomElement(dataset.elements, dicomTag.extendedOffsetTableLengths)
    )
      throw invalidInput('Native DICOM WSI cannot include extended offsets')
    return (region: TileRegion) => nativeTile(source, pixelData.valueOffset, slide, region)
  }
  const frames = await indexDicomEncapsulatedFrames(
    source,
    dataset,
    pixelData,
    slide.numberOfFrames,
    limits,
    'offset-table-frames',
    context.signal,
  )
  return async (region: TileRegion) => {
    const frame = frames[region.frame]
    if (!frame) throw invalidInput('Missing DICOM WSI JPEG frame')
    const encoded = await readDicomEncapsulatedFrameBytes(
      source,
      frame,
      limits.maxEncodedFrameBytes,
      region.signal,
    )
    await jpegTile(encoded, slide, region, limits)
  }
}

export const openDicomWsi = async (
  context: ScientificOpenContext,
  reader: ScientificReaderDescriptor,
  parsed: DicomParsedPart10,
  limits: DicomLimits,
) => {
  const slide = describeWsi(parsed, limits)
  const readTile = await tileReader(context, parsed, slide, limits)
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: slideAxes(slide, context.primary.id),
    sampleType: 'uint8',
    components: [
      { id: 'red', kind: 'red' },
      { id: 'green', kind: 'green' },
      { id: 'blue', kind: 'blue' },
    ],
    metadata: { 'purejsimage:dicom': slide.metadata },
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
    },
  })
  const dataset: ScientificDataset = {
    descriptor,
    async *readPlane(request) {
      const selected = normalizeScientificPlaneReadRequest(descriptor, request)
      const { x, y, width, height, signal } = selected
      const path = selected.fixedIndices.find((f) => f.axisId === 'optical-path')?.index ?? 0
      const z = selected.fixedIndices.find((f) => f.axisId === 'z')?.index ?? 0
      // DICOM PS3.3 C.7.6.17.3 orders TILED_FULL frames by tile column,
      // tile row, focal plane, then Optical Path Sequence item.
      const first = (path * slide.focalPlanes + z) * slide.framesPerPlane
      const stride = width * 3
      for (let top = y; top < y + height; ) {
        throwIfAborted(signal)
        const localY = top % slide.rows
        const rows = Math.min(y + height - top, slide.rows - localY)
        if (rows * stride > limits.maxDecodedFrameBytes)
          throw limitExceeded('DICOM WSI tile band exceeds maxDecodedFrameBytes')
        const output = new Uint8Array(rows * stride)
        const rowFrame = first + Math.floor(top / slide.rows) * slide.across
        for (let left = x; left < x + width; ) {
          throwIfAborted(signal)
          const localX = left % slide.columns
          const columns = Math.min(x + width - left, slide.columns - localX)
          await readTile({
            frame: rowFrame + Math.floor(left / slide.columns),
            x: localX,
            y: localY,
            width: columns,
            height: rows,
            output,
            offset: (left - x) * 3,
            stride,
            ...(signal ? { signal } : {}),
          })
          left += columns
        }
        throwIfAborted(signal)
        yield {
          x,
          y: top,
          width,
          height: rows,
          stride,
          data: output,
          format: { channels: 3, planar: false, sampleType: 'uint8' },
        }
        top += rows
      }
    },
  }
  return singleDatasetDocument({
    context,
    reader,
    metadata: slide.metadata,
    dataset,
    datasetId: 'slide',
    datasetName: 'Whole slide',
  })
}
