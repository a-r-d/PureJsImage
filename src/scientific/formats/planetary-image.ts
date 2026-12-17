import { invalidInput, limitExceeded } from '../../errors.ts'
import { type ImageSource, readExactly } from '../../source.ts'
import type { ScientificDataset, ScientificPlaneReadRequest } from '../dataset.ts'
import { indexAxis } from '../readers/microscopy-shared.ts'

export const imageAxes = (width: number, height: number, bands: number) => {
  const axes = [indexAxis('x', width, 'space'), indexAxis('y', height, 'space')]
  if (bands > 1) axes.push(indexAxis('band', bands, 'channel'))
  return axes
}
export const imageStrides = (
  organization: 'BSQ' | 'BIL' | 'BIP',
  width: number,
  height: number,
  bands: number,
) => {
  if (bands === 1) return [1, width]
  if (organization === 'BSQ') return [1, width, width * height]
  if (organization === 'BIL') return [1, width * bands, width]
  return [bands, width * bands, 1]
}

// Prefixes can be an odd byte count even when samples are multi-byte.
// Present packed logical records without padding to the common array reader.
export const imageRecords = (
  source: ImageSource,
  offset: number,
  records: number,
  payload: number,
  prefix: number,
  suffix: number,
) => {
  const stride = prefix + payload + suffix
  const end = offset + records * stride
  if (!Number.isSafeInteger(end))
    throw limitExceeded('Planetary image extent exceeds safe integers')
  if (end > source.size) throw invalidInput('Truncated planetary image records')
  if (stride === payload) return { source, dataOffset: offset }
  const size = records * payload
  const packed: ImageSource = {
    size,
    async read(at, length, options) {
      if (at < 0 || length < 1 || at > size - length)
        throw invalidInput('Invalid image record range')
      const start = offset + Math.floor(at / payload) * stride + prefix + (at % payload)
      const last = at + length - 1
      const end = offset + Math.floor(last / payload) * stride + prefix + (last % payload) + 1
      if (end - start === length) return source.read(start, length, options)
      if (end - start > 67108864) throw limitExceeded('Planetary record span exceeds 64 MiB')
      const span = await readExactly(source, start, end - start, options)
      const result = new Uint8Array(length)
      let written = 0,
        cursor = 0
      while (written < length) {
        const count = Math.min(length - written, payload - ((at + written) % payload))
        result.set(span.subarray(cursor, cursor + count), written)
        cursor += count + prefix + suffix
        written += count
      }
      return result
    },
  }
  return { source: packed, dataOffset: 0 }
}

// The underlying dataset widens the selected samples without scaling.
// Classify special codes in stored space before applying the linear transform.
export const scaleImage = (
  dataset: ScientificDataset,
  scale: number,
  offset: number,
  excluded: ReadonlySet<number>,
  minimum = -Infinity,
  maximum = Infinity,
): ScientificDataset => ({
  descriptor: dataset.descriptor,
  async *readPlane(request: Readonly<ScientificPlaneReadRequest>) {
    for await (const block of dataset.readPlane(request)) {
      const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.byteLength)
      for (let i = 0; i < view.byteLength; i += 8) {
        const value = view.getFloat64(i)
        view.setFloat64(
          i,
          value < minimum || value > maximum || excluded.has(value)
            ? Number.NaN
            : value * scale + offset,
        )
      }
      yield block
    }
  },
})
