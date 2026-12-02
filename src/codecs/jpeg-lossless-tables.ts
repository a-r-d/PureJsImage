import { invalidInput, unsupportedOperation } from '../errors.ts'
import { type ImageSource, SourceReader } from '../source.ts'
import type { JpegCoefficientImage } from './jpeg-coefficients.ts'
import { zigZag } from './jpeg-encode.ts'

// Only needed for sources that introduce components in separate scans.
const markerAfterEntropy = async (reader: SourceReader, size: number): Promise<number> => {
  let prefix = false
  while (reader.position < size) {
    const start = reader.position
    const chunk = await reader.read(Math.min(65536, size - start))
    for (let i = 0; i < chunk.length; i++) {
      if (!prefix) {
        i = chunk.indexOf(255, i)
        if (i < 0) break
        prefix = true
        continue
      }
      const marker = chunk[i] ?? 0
      if (marker === 255) continue
      prefix = false
      if (marker === 0 || (marker >= 0xd0 && marker <= 0xd7)) continue
      reader.position = start + i + 1
      return marker
    }
  }
  throw invalidInput('JPEG scan ends before its remaining components')
}

// The shared parser exposes the final contents of each DQT slot. A component
// latches its quantizer at its first scan. Verify these agree before emitting
// anything. Common interleaved inputs need only a header read.
export const verifyScanQuantizers = async (
  source: ImageSource,
  image: JpegCoefficientImage,
): Promise<void> => {
  const reader = new SourceReader(source, 2, 4096)
  const agrees = new Set<number>()
  const latched = new Set<number>()
  let scan = 0
  let afterEntropy = false
  while (reader.position < source.size) {
    let marker: number
    if (afterEntropy) marker = await markerAfterEntropy(reader, source.size)
    else {
      if ((await reader.readByte()) !== 255) throw invalidInput('JPEG marker prefix is missing')
      do {
        marker = await reader.readByte()
      } while (marker === 255)
    }
    afterEntropy = false
    if (marker === 0xd9) break
    if (marker === 1) continue
    const length = await reader.read(2)
    const bytes = (length[0] ?? 0) * 256 + (length[1] ?? 0) - 2
    if (marker === 0xdb) {
      const data = await reader.read(bytes)
      for (let offset = 0; offset < bytes; ) {
        const descriptor = data[offset++] ?? 0
        const id = descriptor & 15
        const step = (descriptor >>> 4) + 1
        if (id > 3 || step > 2 || offset + step * 64 > bytes)
          throw invalidInput('Invalid JPEG quantization table')
        const component = image.components.find((c) => c.quantizationTable === id)
        if (component) {
          let equal = true
          for (const natural of zigZag) {
            const value =
              step === 1 ? data[offset] : (data[offset] ?? 0) * 256 + (data[offset + 1] ?? 0)
            if (!value) throw invalidInput('JPEG quantization steps must be positive')
            equal &&= value === component.quantization[natural]
            offset += step
          }
          if (equal) agrees.add(id)
          else agrees.delete(id)
        } else offset += step * 64
      }
    } else {
      reader.skip(bytes)
      if (marker !== 0xda) continue
      const descriptor = image.scans[scan++]
      if (!descriptor) throw invalidInput('JPEG scan count changed during orientation')
      for (const selected of descriptor.components) {
        if (latched.has(selected.id)) continue
        const component = image.components[selected.component]
        if (!component || !agrees.has(component.quantizationTable))
          throw unsupportedOperation(
            'JPEG preserveCoefficients cannot preserve a quantization table redefined after its first use',
          )
        latched.add(selected.id)
      }
      if (latched.size === image.components.length) return
      afterEntropy = true
    }
  }
  throw invalidInput('JPEG image is missing a component scan')
}
