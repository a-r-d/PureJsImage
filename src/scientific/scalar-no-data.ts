import { halfFloat } from '../float16.ts'
import type { ScientificDatasetDescriptor } from './dataset.ts'
import { writeRasterSample } from './samples.ts'

export interface ScalarNoData {
  readonly sample: number
  readonly spatial: number
}

// A decimal header value must compare at the precision of the stored samples.
// NaN never matches a finite sample when no marker is declared.
export const scalarNoData = (
  descriptor: Pick<
    ScientificDatasetDescriptor,
    'sampleType' | 'noDataValue' | 'levels' | 'spatialReference'
  >,
  level?: number,
): ScalarNoData => {
  const marker = (input: number | string | undefined) => {
    if (input === undefined || (typeof input === 'string' && !input.trim())) return Number.NaN
    const value = Number(input)
    if (descriptor.sampleType === 'float32') return Math.fround(value)
    if (descriptor.sampleType === 'float16') {
      const view = new DataView(new ArrayBuffer(2))
      writeRasterSample(view, 0, 'float16', value)
      return halfFloat(view.getUint16(0))
    }
    return value
  }
  const spatial =
    level === undefined
      ? undefined
      : (descriptor.levels?.find((item) => item.level === level)?.spatialReference?.noData ??
        descriptor.spatialReference?.noData)
  return {
    sample: marker(descriptor.noDataValue),
    spatial: marker(spatial?.kind === 'scalar' ? spatial.value : spatial?.values[0]),
  }
}

export const usableScalar = (value: number, missing: ScalarNoData): boolean =>
  Number.isFinite(value) && value !== missing.sample && value !== missing.spatial
