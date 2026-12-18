import { invalidInput } from '../../errors.ts'
import type { InstrumentArray } from './instrument-array.ts'
import { sampleCount } from './instrument-array.ts'
import { indexAxis } from './microscopy-shared.ts'

export function heightField(
  width: number,
  height: number,
  stepX: number,
  stepY: number,
  unit: string,
  data: Uint8Array | Float64Array,
  type: 'float32' | 'float64' | 'uint16' | 'uint32' | 'int32' | 'int16',
  scale: number,
  layout: 'rows' | 'bottom-up' | 'columns-down' = 'rows',
): InstrumentArray {
  const n = sampleCount(width, height)
  const bytes = type === 'float64' ? 8 : type.endsWith('16') ? 2 : 4
  if (
    n * bytes > data.byteLength ||
    !Number.isFinite(scale) ||
    !scale ||
    ![stepX, stepY].every((v) => Number.isFinite(v) && v > 0)
  )
    throw invalidInput('Invalid height field geometry or scale')
  const axes = [
    {
      ...indexAxis('x', width, 'space'),
      unit,
      coordinates: { type: 'linear' as const, origin: 0, step: stepX },
    },
    {
      ...indexAxis('y', height, 'space'),
      unit,
      coordinates: { type: 'linear' as const, origin: 0, step: stepY },
    },
  ]
  const result = {
    axes,
    components: [{ id: 'height', kind: 'scalar' as const, unit }],
    type,
    data,
    scale,
    ...(data instanceof Uint8Array ? { littleEndian: true } : {}),
    id: 'height',
  }
  if (layout === 'rows') return result
  return {
    ...result,
    offset: (height - 1) * (layout === 'columns-down' ? 1 : width) * bytes,
    strides: layout === 'columns-down' ? [height, -1] : [1, -width],
  }
}
