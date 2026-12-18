import { openZipArchive } from '../../archive/zip.ts'
import { invalidInput, unsupportedOperation } from '../../errors.ts'
import { MemorySource } from '../../source.ts'
import { arrayReader, instrument, sampleCount } from './instrument-array.ts'
import { viewOf } from './microscopy-shared.ts'
import { heightField } from './surface-array.ts'

export const vkReaderDescriptor = instrument('vk', 'Keyence VK3, VK4 and VK6', [
  'vk3',
  'vk4',
  'vk6',
])
const header = (b: Uint8Array) => /^VK(?:[34]_|6)/u.test(new TextDecoder().decode(b.subarray(0, 4)))
export const vkReader = arrayReader(vkReaderDescriptor, header, async (input, signal) => {
  let bytes = input
  if (bytes[2] === 54) {
    if (bytes.length < 7) throw invalidInput('Missing VK6 thumbnail')
    const start = viewOf(bytes).getUint32(3, true) + 7
    const zip = await openZipArchive(
      new MemorySource(bytes.subarray(start)),
      { maxMemberBytes: 64 * 1024 * 1024, maxTotalDecodedBytes: 80 * 1024 * 1024 },
      signal,
    )
    bytes = await zip.read('Vk4File', signal ? { signal } : {})
  }
  if (!header(bytes) || bytes[2] === 54 || bytes.length < 80)
    throw invalidInput('Invalid Keyence measurement')
  const v = viewOf(bytes)
  const meta = v.getUint32(12, true),
    base = v.getUint32(36, true)
  if (meta < 80 || base < meta + 180 || base + 796 > bytes.length)
    throw invalidInput('Missing Keyence height plane')
  const w = v.getUint32(base, true),
    h = v.getUint32(base + 4, true)
  if (v.getUint32(base + 8, true) !== 32 || v.getUint32(base + 16, true) !== sampleCount(w, h) * 4)
    throw unsupportedOperation('Expected uncompressed 32-bit Keyence heights')
  return heightField(
    w,
    h,
    v.getUint32(meta + 168, true),
    v.getUint32(meta + 172, true),
    'pm',
    bytes.subarray(base + 796),
    'uint32',
    v.getUint32(meta + 176, true),
  )
})
