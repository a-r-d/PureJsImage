import { throwIfAborted } from '../../abort.ts'
import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { type ImageSource, readExactly } from '../../source.ts'
import {
  normalizeScientificDatasetDescriptor,
  type ScientificDataset,
  type ScientificPlaneReadRequest,
} from '../dataset.ts'
import { openFlirFrame, probeFlir } from '../formats/flir-fff.ts'
import type {
  ScientificOpenContext,
  ScientificReader,
  ScientificReaderDescriptor,
} from '../reader.ts'
import { createContiguousArrayDataset } from './interchange-shared.ts'
import { jpegReader } from './jpeg.ts'
import { indexAxis, microscopyLimits } from './microscopy-shared.ts'
import { pngReader } from './png.ts'
import { arrayDocument, descriptorWithFormatMetadata } from './shared.ts'

export const flirReaderDescriptor = Object.freeze({
  id: 'purejsimage/flir',
  version: '1.0.0',
  format: 'FLIR radiometric JPEG',
  extensions: Object.freeze(['jpg', 'jpeg']),
  mediaTypes: Object.freeze(['image/jpeg']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'multiple', axes: 'xy' }),
})

export interface FlirReaderOptions {
  /** Override detector word order within a PNG. Defaults to the FLIR RawData record byte order. */
  readonly pngByteOrder?: 'little' | 'big'
}

type Frame = Awaited<ReturnType<typeof openFlirFrame>>
const counts = Object.freeze([
  { id: 'counts', name: 'Detector counts', kind: 'intensity' as const },
])

const image = async (
  reader: ScientificReader,
  context: ScientificOpenContext,
  source: ImageSource,
  dimensions?: { readonly width: number; readonly height: number },
) => {
  const document = await reader.open({
    primary: { id: context.primary.id, source },
    ...(context.signal ? { signal: context.signal } : {}),
  })
  const dataset = await document.openDataset('image')
  const [x, y] = dataset.descriptor.axes
  if (dimensions && (x?.length !== dimensions.width || y?.length !== dimensions.height))
    throw invalidInput('FLIR image record dimensions disagree with embedded image')
  return dataset
}

const detector = async (
  context: ScientificOpenContext,
  frame: Frame,
  pngByteOrder: FlirReaderOptions['pngByteOrder'],
): Promise<ScientificDataset> => {
  const { thermal, png } = frame
  const little = png && pngByteOrder !== undefined ? pngByteOrder === 'little' : thermal.little
  const metadata = {
    flir: {
      role: 'thermal',
      encoding: png ? 'png' : 'raw',
      byteOrder: little ? 'little' : 'big',
      cameraModel: frame.cameraModel,
    },
  }
  if (!png) {
    return createContiguousArrayDataset({
      source: thermal.source,
      sourceSampleType: 'uint16',
      sourceLittleEndian: little,
      dataOffset: 0,
      axes: [indexAxis('x', thermal.width), indexAxis('y', thermal.height)],
      components: counts,
      metadata,
      limits: microscopyLimits,
    })
  }
  const dataset = await image(pngReader, context, thermal.source, thermal)
  if (dataset.descriptor.sampleType !== 'uint16' || dataset.descriptor.components.length !== 1)
    throw unsupportedOperation('FLIR thermal PNG must be 16-bit grayscale')
  return Object.freeze({
    descriptor: normalizeScientificDatasetDescriptor({
      ...dataset.descriptor,
      components: counts,
      metadata,
    }),
    async *readPlane(request: Readonly<ScientificPlaneReadRequest>) {
      for await (const block of dataset.readPlane(request)) {
        // Some cameras feed little-endian detector words to the PNG compressor.
        // Swap only decoded grayscale words, never compressed bytes or RGB pixels.
        if (little) {
          const bytes = block.data
          for (let y = 0; y < block.height; y++) {
            const start = y * block.stride
            const end = start + 2 * block.width
            for (let i = start; i < end; i += 2) {
              const low = bytes[i] ?? 0
              bytes[i] = bytes[i + 1] ?? 0
              bytes[i + 1] = low
            }
          }
        }
        yield block
      }
    },
  })
}

const open = async (
  context: ScientificOpenContext,
  descriptor: ScientificReaderDescriptor,
  order?: FlirReaderOptions['pngByteOrder'],
) => {
  throwIfAborted(context.signal)
  const frame = await openFlirFrame(context)
  const thermal = await detector(context, frame, order)
  const preview = await image(jpegReader, context, frame.preview)
  const datasets = [
    { id: 'thermal', name: 'Detector counts', dataset: thermal },
    {
      id: 'preview',
      name: 'JPEG preview',
      dataset: descriptorWithFormatMetadata(preview, 'flir', { role: 'preview' }),
    },
  ]
  if (frame.visible) {
    const soi = await readExactly(frame.visible.source, 0, 2, context)
    if (soi[0] !== 0xff || soi[1] !== 0xd8)
      throw invalidInput('FLIR embedded visible image must be JPEG')
    const visible = await image(jpegReader, context, frame.visible.source, frame.visible)
    datasets.push({
      id: 'visible',
      name: 'Visible camera',
      dataset: descriptorWithFormatMetadata(visible, 'flir', { role: 'visible' }),
    })
  }
  return arrayDocument(context, descriptor, datasets, {
    flir: { cameraModel: frame.cameraModel, fragmentCount: frame.fragmentCount },
  })
}

export const flirReader: ScientificReader = Object.freeze({
  descriptor: flirReaderDescriptor,
  matchesHeader: (bytes: Uint8Array) => bytes[0] === 255 && bytes[1] === 216,
  probe: probeFlir,
  open(context: Readonly<ScientificOpenContext>) {
    return open(context, flirReaderDescriptor)
  },
})

export const createFlirReader = (options: Readonly<FlirReaderOptions> = {}): ScientificReader => {
  const { pngByteOrder } = options
  if (pngByteOrder === undefined) return flirReader
  if (pngByteOrder !== 'little' && pngByteOrder !== 'big')
    throw invalidInput('Invalid FLIR PNG word order')
  const descriptor = Object.freeze({
    ...flirReaderDescriptor,
    version: `${flirReaderDescriptor.version}+png-${pngByteOrder}`,
    capabilities: Object.freeze({ ...flirReaderDescriptor.capabilities, pngByteOrder }),
  })
  return Object.freeze({
    descriptor,
    matchesHeader: (bytes: Uint8Array) => bytes[0] === 255 && bytes[1] === 216,
    probe: probeFlir,
    open(context: Readonly<ScientificOpenContext>) {
      return open(context, descriptor, pngByteOrder)
    },
  })
}
