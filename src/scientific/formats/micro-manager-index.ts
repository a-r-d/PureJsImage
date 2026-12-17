import { type AbortOptions, throwIfAborted } from '../../abort.ts'
import { type ImageSource, readExactly } from '../../source.ts'

// A Micro-Manager multipage TIFF can also have an OME-XML description.
// Require both private header signatures and the referenced index map.
export const probeMicroManagerIndex = async (
  source: ImageSource,
  options: Readonly<AbortOptions>,
  prefix?: Uint8Array,
) => {
  throwIfAborted(options.signal)
  if (source.size < 40) return
  const head = prefix ?? (await readExactly(source, 0, 40, options))
  if (head.length < 16) return
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength)
  const little = view.getUint32(0) === 0x49492a00
  if (!little && view.getUint32(0) !== 0x4d4d002a) return
  if (view.getUint32(8, little) !== 0x0343c790) return
  const first = view.getUint32(4, little)
  const index = view.getUint32(12, little)
  const header = head.length >= 40 ? head : await readExactly(source, 0, 40, options)
  const summary = new DataView(header.buffer, header.byteOffset, header.byteLength)
  if (summary.getUint32(32, little) !== 0x0023f124) return
  const length = summary.getUint32(36, little)
  if (
    length < 2 ||
    index < 40 + length ||
    first < 40 + length ||
    first > source.size - 6 ||
    index > source.size - 28
  )
    return
  const bytes = await readExactly(source, index, 28, options)
  const map = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const count = map.getUint32(4, little)
  const offset = map.getUint32(24, little)
  if (
    map.getUint32(0, little) !== 0x0034b2b7 ||
    !count ||
    index + 8 + count * 20 > source.size ||
    (offset >= index && offset < index + 8 + count * 20) ||
    (first >= index && first < index + 8 + count * 20) ||
    offset < 40 + length ||
    offset > source.size - 6
  )
    return
  return { little, first, index, length, count }
}
