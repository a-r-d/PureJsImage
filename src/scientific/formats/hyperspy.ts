import { invalidInput, unsupportedOperation } from '../../errors.ts'
import type { RasterSampleType } from '../../raster.ts'
import {
  normalizeScientificDatasetDescriptor,
  type ScientificAxisDescriptor,
  type ScientificComponentDescriptor,
} from '../dataset.ts'

const label = (value: unknown) => {
  if (value === undefined || value === null || value === '_None_' || value === '') return undefined
  if (typeof value !== 'string') throw invalidInput('Invalid HyperSpy axis label')
  return value
}

export const hyperSpyDescriptor = (
  path: string,
  sampleType: RasterSampleType,
  shape: readonly number[],
  attributes: readonly Readonly<Record<string, unknown>>[],
  resourceId: string,
  components: readonly ScientificComponentDescriptor[] = [{ id: 'value', kind: 'scalar' }],
) => {
  if (!shape.length) throw unsupportedOperation('HyperSpy data must have at least one axis')
  const navigationAxes: string[] = []
  const signalAxes: string[] = []
  const axes = shape.map((length, index): ScientificAxisDescriptor => {
    const axis = attributes[index]
    if (!axis) throw invalidInput('Missing HyperSpy axis')
    if (axis._type !== undefined && axis._type !== 'UniformDataAxis')
      throw unsupportedOperation('HyperSpy requires uniform axes')
    const { scale, offset, navigate } = axis
    if (
      axis.size !== length ||
      typeof navigate !== 'boolean' ||
      typeof scale !== 'number' ||
      !Number.isFinite(scale) ||
      scale === 0 ||
      typeof offset !== 'number' ||
      !Number.isFinite(offset)
    )
      throw invalidInput(`Invalid HyperSpy axis ${index}`)
    const id = `axis${index}`
    const name = label(axis.name)
    const unit = label(axis.units)
    if (navigate) navigationAxes.push(id)
    else signalAxes.push(id)
    return {
      id,
      length,
      kind:
        unit && /^[mkM]?eV$/.test(unit)
          ? 'spectral'
          : unit?.startsWith('1/')
            ? 'reciprocal-space'
            : 'index',
      ...(name ? { name } : {}),
      ...(unit ? { unit } : {}),
      coordinates: { type: 'linear', origin: offset, step: scale },
      calibration: { kind: 'embedded', resourceId, locator: `${path}/axis-${index}` },
    }
  })
  return normalizeScientificDatasetDescriptor({
    schemaVersion: 1,
    axes,
    sampleType,
    components,
    metadata: { hyperSpy: { path, navigationAxes, signalAxes } },
    capabilities: {
      regionReads: true,
      resolutionLevels: false,
      planeReads: axes.length >= 2 ? { kind: 'any-axis-pair' } : { kind: 'none' },
      seriesReads: { kind: 'any-axis' },
    },
  })
}
