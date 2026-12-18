import { readTiffDocument } from '../../codecs/tiff-read.ts'
import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { bindImageSourceSignal, MemorySource } from '../../source.ts'
import type { TiffDirectory } from '../../tiff/types.ts'
import { arrayReader, instrument, sampleCount } from './instrument-array.ts'
import { elements, instrumentXml, numeric } from './instrument-xml.ts'
import { indexAxis } from './microscopy-shared.ts'

export const lextReaderDescriptor = instrument('lext', 'Olympus LEXT', ['lext'])
async function scalar(page: TiffDirectory, id: number, fallback?: number) {
  const tag = await page.getTag(id, { maxBytes: 8 })
  if (!tag && fallback !== undefined) return fallback
  if (tag?.kind !== 'numbers' || tag.values.length !== 1 || tag.values[0] === undefined)
    throw invalidInput('Expected a scalar LEXT TIFF tag')
  return tag.values[0]
}
export const lextReader = arrayReader(
  lextReaderDescriptor,
  (b) => b[0] === 73 && b[1] === 73 && b[2] === 42 && b[3] === 0,
  async (bytes, signal) => {
    const doc = await readTiffDocument(bindImageSourceSignal(new MemorySource(bytes), signal), {
      maxFrames: 16,
      maxSegmentCount: 1024,
    })
    const [header, ...pages] = doc.topLevelDirectories
    const tag = await header?.getTag(270, { maxBytes: 262144 })
    if (tag?.kind !== 'ascii') throw unsupportedOperation('Missing LEXT metadata')
    const xml = instrumentXml(new TextEncoder().encode(tag.value.trim()), 'TiffTagDescData')
    const value = (name: string) => {
      const fields = Array.from(elements(xml, name))
      if (fields.length !== 1) throw invalidInput('Missing or ambiguous LEXT calibration')
      return numeric(fields[0]?.text)
    }
    if (value('HeightDataUnitZ') !== 2) throw unsupportedOperation('Unsupported LEXT height unit')
    const scale = value('HeightDataPerPixelZ') * 1e-6
    if (!(scale > 0)) throw invalidInput('Invalid LEXT height scale')
    let page: TiffDirectory | undefined
    for (const p of pages) {
      const description = await p.getTag(270, { maxBytes: 256 })
      if (description?.kind !== 'ascii' || description.value.trim() !== 'HEIGHT') continue
      if (page) throw unsupportedOperation('Multiple LEXT height pages')
      page = p
    }
    if (
      page?.samplesPerPixel !== 1 ||
      page.bitsPerSample[0] !== 16 ||
      page.sampleFormats[0] !== 1 ||
      page.photometric !== 1 ||
      page.compression !== 1 ||
      page.tiled ||
      (await scalar(page, 274, 1)) !== 1 ||
      (await scalar(page, 317, 1)) !== 1 ||
      (await scalar(page, 266, 1)) !== 1 ||
      (await scalar(page, 278, page.height)) < page.height
    )
      throw unsupportedOperation('Expected an uncompressed unsigned 16-bit LEXT HEIGHT strip')
    const offset = await scalar(page, 273),
      length = await scalar(page, 279)
    if (length !== sampleCount(page.width, page.height) * 2 || offset + length > bytes.length)
      throw invalidInput('Invalid LEXT strip extent')
    // Lateral tag values are nominal. Do not infer corrected distances without device settings.
    return {
      axes: [indexAxis('x', page.width, 'space'), indexAxis('y', page.height, 'space')],
      components: [{ id: 'height', kind: 'scalar', unit: 'µm' }],
      data: bytes.subarray(offset, offset + length),
      type: 'uint16',
      littleEndian: true,
      scale,
    }
  },
  true,
)
