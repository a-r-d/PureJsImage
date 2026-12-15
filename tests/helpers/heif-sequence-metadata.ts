import { experimentalHeicCodec } from '../../src/codec-entries/experimental/heic.ts'
import { inspectHeifBitstream } from '../../src/codecs/heif.ts'
import { defaultImageLimits } from '../../src/limits.ts'
import { HostileSource, reusedSource } from '../hostile-source.ts'

export const thumbnailPixel = async (bytes: Uint8Array) => {
  const decoder = await experimentalHeicCodec.createDecoder?.(
    new HostileSource(bytes),
    defaultImageLimits,
    { resolutionLevel: 1 },
  )
  if (!decoder) throw new Error('Missing HEIC decoder')
  for await (const block of decoder.decode()) {
    const pixel = [...block.data.subarray(0, 4)]
    block.release?.()
    return pixel
  }
  throw new Error('Missing HEIF thumbnail')
}

export const sequenceMetadata = async (bytes: Uint8Array, scratch?: Uint8Array) => {
  const source = reusedSource(bytes, scratch)
  const metadata = await experimentalHeicCodec.preservedMetadata?.(source, defaultImageLimits, {
    frame: 0,
    icc: true,
    exif: false,
  })
  const inspection = await inspectHeifBitstream(source)
  return {
    icc: Array.from(metadata?.icc ?? []),
    nalTypes: inspection.codedImages[0]?.configuration.arrays.flatMap((array) =>
      array.nalUnits.map((nal) => ((nal.data[0] ?? 0) >>> 1) & 63),
    ),
  }
}
