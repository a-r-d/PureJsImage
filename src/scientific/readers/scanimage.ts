import { isTiff } from '../../codecs/tiff-signature.ts'
import { throwIfAborted } from '../../abort.ts'
import { openTiffDocument } from '../../codecs/tiff.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { defaultImageLimits, validateImageDimensions } from '../../limits.ts'
import { type ImageSource, readExactly } from '../../source.ts'
import type { TiffDirectory } from '../../tiff/types.ts'
import { scanImageFrame, scanImageSettings } from '../formats/scanimage.ts'
import { probeTiffTags } from '../formats/slide-tiff-probe.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'
import { createContiguousArrayDataset } from './interchange-shared.ts'
import {
  checkExtent,
  indexAxis,
  indexedPlaneSource,
  microscopyLimits,
  viewOf,
} from './microscopy-shared.ts'
import { singleDatasetDocument } from './shared.ts'

export const scanImageReaderDescriptor = Object.freeze({
  id: 'purejsimage/scanimage',
  version: '1.0.0',
  format: 'ScanImage TIFF',
  extensions: Object.freeze(['tif', 'tiff']),
  mediaTypes: Object.freeze(['image/tiff', 'image/x-tiff']),
  capabilities: Object.freeze({ resources: 'single', datasets: 'single', axes: 'xyzct' }),
})

const ascii = async (page: TiffDirectory, tag: number) => {
  if (tag === 315 && !page.getTagInfo?.(tag)?.count) return undefined
  const value = await page.getTag(tag, { maxBytes: tag === 270 ? 65536 : 1048576 })
  if (value?.kind !== 'ascii') throw invalidInput(`Invalid ScanImage TIFF text tag ${tag}`)
  return value.value
}

// Version 4 normally has a shared block directly after the BigTIFF header.
// Older writers store the same settings separately beside every frame.
const hasStaticSettings = async (
  context: ScientificOpenContext,
  first: TiffDirectory,
  software: string,
  roi: string | undefined,
) => {
  if (first.offset < 32) return false
  const data = viewOf(await readExactly(context.primary.source, 16, 16, context))
  if (data.getUint32(0, true) !== 117637889) return false
  if (data.getUint32(4, true) !== 4)
    throw unsupportedOperation('Unsupported ScanImage BigTIFF version')
  const settingsBytes = data.getUint32(8, true)
  const roiBytes = data.getUint32(12, true)
  if (
    settingsBytes !== first.getTagInfo?.(305)?.count ||
    roiBytes !== (first.getTagInfo?.(315)?.count ?? 0) ||
    32 + settingsBytes + roiBytes > first.offset
  )
    throw invalidInput('Inconsistent ScanImage static header lengths')
  const block = await readExactly(context.primary.source, 32, settingsBytes + roiBytes, context)
  const decoder = new TextDecoder()
  if (
    decoder.decode(block.subarray(0, settingsBytes)) !== `${software}\0` ||
    (roiBytes > 0 && decoder.decode(block.subarray(settingsBytes)) !== `${roi}\0`)
  )
    throw invalidInput('ScanImage static metadata disagrees with TIFF tags')
  return true
}

const values = async (page: TiffDirectory, tag: number, count: number) => {
  const info = page.getTagInfo?.(tag)
  if (info?.count !== count || ![3, 4, 16].includes(info.fieldType))
    throw invalidInput(`Invalid ScanImage TIFF integer tag ${tag}`)
  const data = await page.getTag(tag, { maxBytes: 524288 })
  if (data?.kind === 'numbers') return data.values
  if (data?.kind === 'bigints')
    return data.values.map((value) => {
      const n = Number(value)
      if (!Number.isSafeInteger(n)) throw limitExceeded('ScanImage TIFF integer exceeds safe range')
      return n
    })
  throw invalidInput(`Invalid ScanImage TIFF integer tag ${tag}`)
}

const frameOffset = async (page: TiffDirectory, size: number) => {
  if (
    page.tiled ||
    page.subIfds.length ||
    page.samplesPerPixel !== 1 ||
    page.photometric !== 1 ||
    page.compression !== 1 ||
    page.bitsPerSample[0] !== 16 ||
    (page.sampleFormats[0] !== 1 && page.sampleFormats[0] !== 2)
  )
    throw unsupportedOperation('ScanImage requires uncompressed scalar 16-bit pages')
  for (const tag of [266, 274, 317]) {
    if (page.getTagInfo?.(tag) && (await values(page, tag, 1))[0] !== 1)
      throw unsupportedOperation('ScanImage requires top-left TIFF strips without prediction')
  }
  const rows = page.getTagInfo?.(278) ? (await values(page, 278, 1))[0] : page.height
  if (!rows) throw invalidInput('Missing ScanImage strip height')
  const count = Math.ceil(page.height / rows)
  const offsets = await values(page, 273, count)
  const lengths = await values(page, 279, count)
  const start = offsets[0] ?? 0
  if (start < 16) throw invalidInput('Invalid ScanImage strip offset')
  const rowBytes = 2 * page.width
  checkExtent(start, rowBytes * page.height, size)
  for (let i = 0; i < count; i++) {
    if (lengths[i] !== rowBytes * Math.min(rows, page.height - i * rows))
      throw invalidInput('Invalid ScanImage strip length')
    if (offsets[i] !== start + rowBytes * (i * rows))
      throw unsupportedOperation('ScanImage requires contiguous strips within each page')
  }
  return start
}

const readSeries = async (context: ScientificOpenContext) => {
  const { source, id: resourceId } = context.primary
  let remaining = 64 * 1024 * 1024
  const metadataSource: ImageSource = {
    size: source.size,
    read(offset, length, options) {
      remaining -= length
      if (remaining < 0) throw limitExceeded('ScanImage metadata exceeds 64 MiB')
      return source.read(offset, length, options)
    },
  }
  const file = await openTiffDocument(metadataSource, {
    maxInputBytes: 4_398_046_511_104,
    maxFrames: 16384,
    ...(context.signal ? { signal: context.signal } : {}),
  })
  if (!file.bigTiff || !file.littleEndian)
    throw unsupportedOperation('ScanImage requires little-endian BigTIFF')
  const pages = file.topLevelDirectories
  const first = pages[0]
  if (!first) throw invalidInput('Missing ScanImage pages')
  const firstFrame = scanImageFrame((await ascii(first, 270)) ?? '')
  const software = (await ascii(first, 305)) ?? ''
  const roi = await ascii(first, 315)
  const { saved, entries, xyz, depth } = scanImageSettings(software, roi, resourceId)
  const common = await hasStaticSettings(context, first, software, roi)
  const { width, height } = first
  validateImageDimensions(width, height, 1, defaultImageLimits, 2)
  if (width !== xyz[0]?.length || height !== xyz[1]?.length)
    throw invalidInput('ScanImage field dimensions disagree with the TIFF pages')
  const channels = saved.length
  const times = pages.length / (channels * depth)
  if (!Number.isInteger(times) || (firstFrame.numberInAcquisition - 1) % depth !== 0)
    throw unsupportedOperation('ScanImage requires complete volumes starting at the first slice')
  const planeBytes = width * height * 2
  const offsets: number[] = []
  const stamps: number[] = []
  for (const page of pages) {
    throwIfAborted(context.signal)
    if (
      page.width !== width ||
      page.height !== height ||
      page.sampleFormats[0] !== first.sampleFormats[0]
    )
      throw invalidInput('Inconsistent ScanImage page geometry or sample type')
    if (page !== first) {
      if (common) {
        for (const tag of [305, 315])
          if (page.getTagInfo?.(tag)?.count !== first.getTagInfo?.(tag)?.count)
            throw invalidInput('Inconsistent ScanImage static metadata size')
      } else if ((await ascii(page, 305)) !== software || (await ascii(page, 315)) !== roi) {
        throw unsupportedOperation('ScanImage settings change between pages')
      }
    }
    const frame = page === first ? firstFrame : scanImageFrame((await ascii(page, 270)) ?? '')
    const i = Math.floor(offsets.length / channels)
    if (
      frame.acquisition !== firstFrame.acquisition ||
      frame.number !== firstFrame.number + i ||
      frame.numberInAcquisition !== firstFrame.numberInAcquisition + i
    )
      throw invalidInput('Missing, repeated or reordered ScanImage frames')
    if (offsets.length % channels === 0) {
      if (frame.time <= (stamps[i - 1] ?? -Infinity))
        throw invalidInput('ScanImage frame timestamps must increase')
      stamps.push(frame.time)
    } else if (stamps[i] !== frame.time) throw invalidInput('ScanImage channel timestamps disagree')
    offsets.push(await frameOffset(page, source.size))
  }
  let end = 0
  for (const start of [...offsets].sort((a, b) => a - b)) {
    if (start < end) throw invalidInput('Overlapping ScanImage frames')
    end = start + planeBytes
  }
  const sampleType = first.sampleFormats[0] === 2 ? 'int16' : 'uint16'
  return {
    offsets,
    xyz,
    entries,
    depth,
    times,
    stamps,
    planeBytes,
    width,
    height,
    sampleType,
    metadata: {
      savedChannels: saved,
      firstFrameNumber: firstFrame.number,
      firstFrameNumberAcquisition: firstFrame.numberInAcquisition,
      acquisitionNumber: firstFrame.acquisition,
      frameTimestampsSeconds: stamps,
    },
  } as const
}

export const scanImageReader: ScientificReader = Object.freeze({
  descriptor: scanImageReaderDescriptor,
  matchesHeader: isTiff,
  async probe(context: Readonly<ScientificOpenContext>) {
    throwIfAborted(context.signal)
    const text = await probeTiffTags(context, { requireTiles: false, maxDescriptionBytes: 512 })
    const matched =
      text !== undefined &&
      /^\s*(?:frameNumbers\s*=|\{\s*"FrameHeader"\s*:)/.test(text) &&
      text.includes('acquisitionNumbers') &&
      text.includes('frameNumberAcquisition') &&
      text.includes('frameTimestamps_sec')
    return { confidence: matched ? 1 : 0 }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    const {
      offsets,
      xyz,
      entries,
      depth,
      times,
      stamps,
      planeBytes,
      width,
      height,
      sampleType,
      metadata,
    } = await readSeries(context)
    const source = indexedPlaneSource(
      context.primary.source,
      offsets.length,
      planeBytes,
      async (i) => {
        const offset = offsets[i]
        if (offset === undefined) throw invalidInput('Missing ScanImage frame')
        return offset
      },
    )
    // Stored order is saved channel, then Z, then volume. Slice acquisition
    // times can differ within a volume, so retain every timestamp in metadata.
    const pixels = width * height
    const channels = entries.length
    const dataset = createContiguousArrayDataset({
      source,
      dataOffset: 0,
      sourceSampleType: sampleType,
      sourceLittleEndian: true,
      axes: [
        ...xyz,
        { ...indexAxis('channel', channels, 'channel'), entries },
        {
          ...indexAxis('time', times, 'time'),
          unit: 's',
          coordinates: { type: 'lookup', values: stamps.filter((_, i) => i % depth === 0) },
          calibration: {
            kind: 'embedded',
            resourceId: context.primary.id,
            locator: 'ImageDescription.frameTimestamps_sec',
            note: 'First frame in each volume',
          },
        },
      ],
      axisStrides: [1, width, pixels * channels, pixels, pixels * channels * depth],
      components: [{ id: 'value', kind: 'intensity' }],
      metadata,
      limits: microscopyLimits,
    })
    return singleDatasetDocument({
      context,
      reader: scanImageReaderDescriptor,
      metadata,
      dataset,
      datasetId: 'image-0',
      datasetName: 'ScanImage',
    })
  },
})
