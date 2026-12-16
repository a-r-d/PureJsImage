import { inspectJpegXlSource, JpegXlCodestreamSource } from '../../src/codecs/jpegxl-container.ts'
import { readJpegXlSourceFrameStructures } from '../../src/codecs/jpegxl-decode.ts'
import { resolveJpegXlLimits } from '../../src/codecs/jpegxl-limits.ts'
import { tryParallelJpegXlDecode } from '../../src/codecs/jpegxl-parallel-decode.ts'
import { JpegXlVarDctMemoryLedger } from '../../src/codecs/jpegxl-vardct-memory.ts'
import { defaultImageLimits } from '../../src/limits.ts'
import type { ImageRuntime } from '../../src/runtime.ts'
import { MemorySource, readExactly } from '../../src/source.ts'

// Run the same band scheduler below the public size threshold. Use a small
// image with partial groups at the right and bottom edges.
export const decodeBands = async (
  bytes: Uint8Array,
  runtime: ImageRuntime,
  maxDecodedBytes: number = defaultImageLimits.maxDecodedBytes,
) => {
  const source = new MemorySource(bytes)
  const limits = { ...defaultImageLimits, maxDecodedBytes }
  const structure = await inspectJpegXlSource(source, resolveJpegXlLimits())
  const logical = new JpegXlCodestreamSource(source, structure)
  const [frame] = await readJpegXlSourceFrameStructures(logical, limits)
  if (!frame) throw new Error('Missing test frame')
  const sections: Uint8Array[] = []
  for (const section of frame.sections) {
    sections.push(Uint8Array.from(await readExactly(logical, section.offset, section.length)))
  }
  const memory = new JpegXlVarDctMemoryLedger(maxDecodedBytes)
  const result = await tryParallelJpegXlDecode(frame, sections, limits, memory, runtime, 2)
  result?.release()
  if (memory.liveBytes !== 0) throw new Error('Unreleased JPEG XL band memory')
  return result?.data
}
