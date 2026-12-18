import { throwIfAborted } from '../../abort.ts'
import { limitExceeded } from '../../errors.ts'
import {
  normalizeScientificDatasetDescriptor,
  normalizeScientificPlaneReadRequest,
  type ScientificDataset,
  type ScientificMetadataObject,
} from '../../scientific/dataset.ts'
import { type ImageSource, readExactly } from '../../source.ts'

interface ByteBil {
  readonly width: number
  readonly height: number
  readonly bands: readonly string[]
  readonly offset: number
  readonly storage: 'int8' | 'uint8' | 'packed4'
}

// A band occupies a complete number of bytes in each row. Interleave the
// selected columns one row at a time. Signed bytes keep their original bits.
export function byteBilDataset(
  source: ImageSource,
  layout: ByteBil,
  metadata: ScientificMetadataObject,
  singleBand?: number,
): ScientificDataset {
  const { width, height, bands, offset, storage } = layout
  const packed = storage === 'packed4'
  const sampleType = storage === 'int8' ? 'int8' : 'uint8'
  const first = singleBand ?? 0
  const channels = singleBand === undefined ? bands.length : 1
  const bandBytes = packed ? width / 2 : width
  const descriptor = normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes: [
      { id: 'x', kind: 'space', length: width, coordinates: { type: 'index' } },
      { id: 'y', kind: 'space', length: height, coordinates: { type: 'index' } },
    ],
    components: bands.slice(first, first + channels).map((id) => ({ id, kind: 'scalar' })),
    sampleType,
    metadata,
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: { kind: 'ordered-axis-pairs', pairs: [['x', 'y']] },
    },
  })
  const format = Object.freeze({ sampleType, channels, planar: false })
  return {
    descriptor,
    async *readPlane(request) {
      const selected = normalizeScientificPlaneReadRequest(descriptor, request)
      const { x, y, width: w, height: h } = selected
      throwIfAborted(selected.signal)
      const stride = w * channels
      if (stride > 67108864 || h * channels > 1048576)
        throw limitExceeded('BIL window exceeds row or read limit')
      const options = selected.signal ? { signal: selected.signal } : {}
      const start = packed ? Math.floor(x / 2) : x
      const length = packed ? Math.ceil((x + w) / 2) - start : w
      for (let row = y; row < y + h; row++) {
        const data = new Uint8Array(stride)
        for (let band = 0; band < channels; band++) {
          throwIfAborted(selected.signal)
          const pos = offset + (row * bands.length + first + band) * bandBytes + start
          const bytes = await readExactly(source, pos, length, options)
          if (packed) {
            // High nibble first. A crop may start on the low nibble.
            const skip = x & 1
            for (let i = skip, j = band; i < skip + w; i++, j += channels) {
              const pair = bytes[i >>> 1] ?? 0
              data[j] = i & 1 ? pair & 15 : pair >>> 4
            }
          } else if (channels === 1) data.set(bytes)
          else for (let i = 0, j = band; i < w; i++, j += channels) data[j] = bytes[i] ?? 0
        }
        yield { x, y: row, width: w, height: 1, stride, format, data }
      }
    },
  }
}
