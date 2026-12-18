import { openZipArchive } from '../../archive/zip.ts'
import { unsupportedOperation } from '../../errors.ts'
import { MemorySource } from '../../source.ts'
import { xmlChild } from '../../xml.ts'
import { arrayReader, instrument, sampleCount } from './instrument-array.ts'
import { instrumentXml, numeric } from './instrument-xml.ts'
import { heightField } from './surface-array.ts'
export const pluxReaderDescriptor = instrument('plux', 'Sensofar PLU-X', ['plux'])
export const pluxReader = arrayReader(
  pluxReaderDescriptor,
  (b) => b[0] === 80 && b[1] === 75 && b[2] === 3 && b[3] === 4,
  async (bytes, signal) => {
    const zip = await openZipArchive(
      new MemorySource(bytes),
      { maxMemberBytes: 32 * 1024 * 1024, maxTotalDecodedBytes: 64 * 1024 * 1024 },
      signal,
    )
    const options = signal ? { signal } : {}
    const header = xmlChild(instrumentXml(await zip.read('index.xml', options), 'xml'), 'GENERAL')
    if (!header || xmlChild(header, 'TYPE')?.text.trim() !== '2')
      throw unsupportedOperation('Expected PLU-X height data')
    const field = (key: string) => numeric(xmlChild(header, key)?.text)
    const w = field('IMAGE_SIZE_X'),
      h = field('IMAGE_SIZE_Y')
    if (zip.get('LAYER_0.raw')?.uncompressedBytes !== sampleCount(w, h) * 4)
      throw unsupportedOperation('Expected a PLU-X float32 layer')
    return heightField(
      w,
      h,
      field('FOV_X'),
      field('FOV_Y'),
      'µm',
      await zip.read('LAYER_0.raw', options),
      'float32',
      1,
    )
  },
  true,
)
