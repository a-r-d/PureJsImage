import { throwIfAborted } from '../abort.ts'
import { ImageError, limitExceeded } from '../errors.ts'
import { gainMapDimensionsAreCompatible } from '../gain-map-math.ts'
import type { PrepareGainMap } from '../gain-map-pipeline.ts'
import { isMetadataOperation, normalizedRotation, type PipelineOperation } from '../pipeline.ts'
import { Uint8ArraySink } from '../sink.ts'
import { MemorySource } from '../source.ts'
import { readBundle } from './jpegxl-gain-box.ts'
import { inspectJpegXl } from './jpegxl-inspect.ts'

/** Maps are encoded sample values, even when the base resize uses linear light.
 * Keep an untouched map compressed. For geometry that depends on base pixel
 * coordinates, align it to the base first and replay the same operations. */
export const preserveJpegXlGainMap: PrepareGainMap = async (
  context,
  operations,
  width,
  height,
  run,
  signal,
) => {
  const encode = operations.findLast((op) => op.type === 'encode')
  const requested = encode?.format === 'jpegxl' ? encode.options : {}
  if (
    requested.gainMap === false ||
    requested.container === false ||
    requested.toneMapping ||
    requested.intrinsicSize ||
    requested.sampleBitDepth ||
    requested.alphaBitDepth
  )
    return
  const edits: PipelineOperation[] = []
  for (const operation of operations) {
    const { type } = operation
    if (type === 'encode' || isMetadataOperation(type)) continue
    if (type === 'resize') {
      edits.push({
        ...operation,
        colorSpace: 'encoded',
        ...(operation.fit === 'contain' && { background: '#000000' as const }),
      })
    } else if (
      type === 'crop' ||
      type === 'flip' ||
      type === 'flop' ||
      type === 'autoOrient' ||
      (type === 'rotate' && normalizedRotation(operation.degrees) % 90 === 0)
    ) {
      edits.push(operation)
    } else return
  }
  const abort = signal ? { signal } : {}
  const options = { ...abort, limits: context.limits }
  const working = Math.min(
    requested.maxWorkingBytes ?? context.limits.maxDecodedBytes,
    context.limits.maxDecodedBytes,
  )
  const output = requested.maxOutputBytes ?? 134_217_728
  const base = await inspectJpegXl(context.source, options)
  if (
    base.bitDepth !== 8 ||
    base.exponentBits !== 0 ||
    (base.encodedColor !== 'srgb' && base.encodedColor !== 'gray')
  )
    return
  const orientation = edits.some((op) => op.type === 'autoOrient') ? 1 : base.orientation
  if (requested.orientation !== undefined && requested.orientation !== orientation) return
  // Leave space for the outer box length, type and at least one byte of base samples.
  const bundle = await readBundle(context.source, base, options, working - 9).catch(
    (error: unknown) => {
      if (
        !requested.gainMap &&
        error instanceof ImageError &&
        error.code === 'UNSUPPORTED_OPERATION'
      )
        return undefined
      throw error
    },
  )
  if (bundle?.metadata.baseRendition !== 'sdr' || !bundle.metadata.useBaseColorSpace) return
  const { map, header, codestream } = bundle
  if (!edits.length) return { header, codestream }
  // A padded background needs a neutral gain. Zero is only neutral for
  // maps with a zero minimum and equal base and alternate offsets.
  if (
    edits.some((op) => op.type === 'resize' && op.fit === 'contain') &&
    bundle.metadata.minimum.some(
      (v, c) => v !== 0 || bundle.metadata.offsetSdr[c] !== bundle.metadata.offsetHdr[c],
    )
  )
    return
  const resize = edits.length === 1 && edits[0]?.type === 'resize' ? edits[0] : undefined
  const directResize =
    resize &&
    resize.fit !== 'contain' &&
    (!resize.width || !resize.height || (resize.fit ?? 'cover') !== 'cover')
  if (
    directResize &&
    map.width <= width &&
    map.height <= height &&
    gainMapDimensionsAreCompatible({ width, height }, map)
  )
    return { header, codestream }
  if (
    map.bitDepth !== 8 ||
    map.icc.present ||
    (map.encodedColor !== 'gray' && map.encodedColor !== 'srgb')
  )
    return
  const useBaseGrid = edits.some((op) => op.type === 'crop' || op.type === 'resize')
  if (directResize) {
    edits[0] = { type: 'resize', width, height, fit: 'fill', kernel: resize.kernel ?? 'bilinear' }
  } else if (useBaseGrid && (base.width !== map.width || base.height !== map.height))
    edits.unshift({
      type: 'resize',
      width: base.width,
      height: base.height,
      fit: 'fill',
      kernel: 'bilinear',
    })
  // Reserve the input map and space for the collecting sink and its final copy.
  const available = working - codestream.length - header.length - 8
  const maxOutputBytes = Math.min(output - header.length - 8, Math.floor(available / 3))
  if (maxOutputBytes < 1)
    throw limitExceeded('JPEG XL gain-map transform exceeds working or output limit')
  const maxWorkingBytes = available - maxOutputBytes
  edits.push({
    type: 'encode',
    format: 'jpegxl',
    options: {
      container: false,
      gainMap: false,
      mode: 'lossless',
      effort: 1,
      maxWorkingBytes,
      maxOutputBytes,
    },
  })
  const sink = new Uint8ArraySink()
  await run(
    {
      ...context,
      source: new MemorySource(codestream),
      frame: undefined,
      alphaChannel: undefined,
      limits: { ...context.limits, maxDecodedBytes: maxWorkingBytes },
    },
    edits,
    sink,
    abort,
  )
  throwIfAborted(signal)
  const transformed = sink.toUint8Array()
  const result = await inspectJpegXl(transformed, {
    ...abort,
    limits: { ...context.limits, maxInputBytes: maxOutputBytes },
  })
  if (
    result.extraChannels ||
    result.orientation !== orientation ||
    (useBaseGrid
      ? result.width !== width || result.height !== height
      : !gainMapDimensionsAreCompatible({ width, height }, result))
  )
    return
  return { header, codestream: transformed }
}
