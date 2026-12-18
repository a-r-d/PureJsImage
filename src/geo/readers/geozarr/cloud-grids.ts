import { invalidInput, limitExceeded, unsupportedFormat } from '../../../errors.ts'
import type { ZarrStore } from '../../../zarr/core.ts'
import type { GeoAffineTransform, GeoDiagnostic } from '../../contracts.ts'
import type { GeoZarrConventionMetadata } from '../../conventions/geozarr/index.ts'

export type GeoZarrSelection =
  | {
      readonly kind: 'group-pyramid'
      readonly variables: readonly string[]
      readonly levels: readonly string[]
    }
  | { readonly kind: 'cf-latlon'; readonly variables: readonly string[] }

function names(input: readonly string[], maximum: number) {
  if (!Array.isArray(input) || !input.length || input.length > maximum)
    throw limitExceeded('Invalid GeoZarr selection size')
  if (
    input.some(
      (name) => typeof name !== 'string' || !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,254}$/u.test(name),
    ) ||
    new Set(input).size !== input.length
  )
    throw invalidInput('Expected distinct GeoZarr child names')
  return [...input]
}

export function selectionNames(
  selection: GeoZarrSelection,
  maxDatasets: number,
  maxLevels: number,
) {
  const variables = names(selection.variables, maxDatasets)
  if (selection.kind === 'cf-latlon') return { variables, levels: [] }
  if (selection.kind !== 'group-pyramid') throw invalidInput('Unknown GeoZarr selection')
  return { variables, levels: names(selection.levels, maxLevels) }
}

function sameVector(value: unknown, expected: readonly (number | string)[]) {
  return (
    Array.isArray(value) &&
    value.length === expected.length &&
    expected.every((v, i) => v === value[i])
  )
}

// CF coordinate vectors are sample centers. Check every value before deriving
// an affine, including interior cells and the signs of both steps. Stored
// values are rounded (a float32 0.1 degree vector is never exact), so each
// value must lie on the line through the first and last values, within 16
// units of roundoff of the largest coordinate in the stored type. That covers
// rounding of each value, both ends and producer arithmetic. At 180 degrees in
// float32 it is 0.2% of a 0.1 degree cell.
async function cfAxis(
  store: ZarrStore,
  name: string,
  unit: string,
  maximum: number,
  signal?: AbortSignal,
) {
  const array = await store.openArray(name, signal)
  const size = array.shape[0] ?? 0
  if (size > maximum) throw limitExceeded('GeoZarr axis exceeds maxCoordinateValues')
  const attrs = array.attributes
  if (
    !sameVector(array.dimensionNames, [name]) ||
    size < 2 ||
    attrs.units !== unit ||
    (attrs.axis !== undefined && attrs.axis !== (name === 'latitude' ? 'Y' : 'X')) ||
    (attrs.standard_name !== undefined && attrs.standard_name !== name) ||
    attrs.scale_factor !== undefined ||
    attrs.add_offset !== undefined ||
    (array.dataType !== 'float32' && array.dataType !== 'float64')
  )
    throw unsupportedFormat('Expected an unpacked CF coordinate vector with angular units')
  const data = await store.readRegion(array, [0], [size], signal)
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const float32 = array.dataType === 'float32'
  const at = (i: number) => (float32 ? view.getFloat32(i * 4) : view.getFloat64(i * 8))
  const start = at(0)
  const last = at(size - 1)
  const step = (last - start) / (size - 1)
  const tolerance = 16 * (float32 ? 2 ** -24 : 2 ** -53) * Math.max(Math.abs(start), Math.abs(last))
  // A step above twice the tolerance also keeps accepted samples strictly monotonic.
  if (!Number.isFinite(step) || !(Math.abs(step) > 2 * tolerance))
    throw invalidInput('Invalid GeoZarr coordinate step')
  for (let i = 0; i < size; i++) {
    const value = at(i)
    if (
      !Number.isFinite(value) ||
      !(Math.abs(value - (start + i * step)) <= tolerance) ||
      value === attrs._FillValue ||
      value === attrs.missing_value ||
      (array.fill.kind === 'defined' && value === array.fill.numeric) ||
      (name === 'latitude' ? Math.abs(value) > 90 : value < -180 || value > 360)
    )
      throw unsupportedFormat('Missing or irregular GeoZarr coordinate')
  }
  if (name === 'longitude' && Math.abs(last - start) > 360)
    throw invalidInput('GeoZarr longitude spans more than one revolution')
  return { start, step, size, array }
}

export async function cfGrid(store: ZarrStore, maximum: number, signal?: AbortSignal) {
  const x = await cfAxis(store, 'longitude', 'degrees_east', maximum, signal)
  const y = await cfAxis(store, 'latitude', 'degrees_north', maximum, signal)
  const affine: GeoAffineTransform = [x.step, 0, x.start, 0, y.step, y.start]
  return {
    affine,
    width: x.size,
    height: y.size,
    dimensions: ['latitude', 'longitude'] as const,
    coordinates: [x.array, y.array],
  }
}

export async function pyramidGrid(
  store: ZarrStore,
  convention: GeoZarrConventionMetadata,
  name: string,
  diagnostics: GeoDiagnostic[],
  signal?: AbortSignal,
) {
  const root = convention.group.node.attributes
  const level = convention.multiscales?.layout.find((item) => item.asset === name)
  if (convention.multiscales?.layout.filter((l) => l.asset === name).length !== 1)
    throw invalidInput('Missing or ambiguous GeoZarr pyramid level')
  const affine = level?.spatialTransform
  const shape = level?.spatialShape
  if (
    !affine ||
    !shape ||
    affine[0] <= 0 ||
    affine[4] >= 0 ||
    affine[1] !== 0 ||
    affine[3] !== 0 ||
    Object.keys(root).some((key) => key.startsWith('proj:') && key !== 'proj:code') ||
    !sameVector(root['spatial:dimensions'], ['y', 'x']) ||
    (root['spatial:registration'] ?? 'pixel') !== 'pixel' ||
    typeof root['proj:code'] !== 'string' ||
    !/^EPSG:[1-9]\d*$/u.test(root['proj:code'])
  )
    throw unsupportedFormat('Expected a declared north-up GeoZarr pyramid level with EPSG metadata')
  const attrs = (await store.openGroup(name, signal)).attributes
  if (
    !sameVector(attrs['spatial:transform'], affine) ||
    !sameVector(attrs['spatial:shape'], shape) ||
    (attrs['spatial:dimensions'] !== undefined &&
      !sameVector(attrs['spatial:dimensions'], ['y', 'x'])) ||
    (attrs['spatial:registration'] ?? 'pixel') !== 'pixel' ||
    attrs['proj:code'] !== root['proj:code'] ||
    (attrs.grid_mapping !== undefined && attrs.grid_mapping !== 'spatial_ref') ||
    Object.keys(attrs).some((key) => key.startsWith('proj:') && key !== 'proj:code')
  )
    throw invalidInput('Conflicting GeoZarr level geometry or CRS')
  const [height, width] = shape
  const bbox = attrs['spatial:bbox']
  if (
    bbox !== undefined &&
    !sameVector(bbox, [
      affine[2],
      affine[5] + height * affine[4],
      affine[2] + width * affine[0],
      affine[5],
    ])
  ) {
    diagnostics.push({
      severity: 'warning',
      code: 'source-bounds-differ',
      path: name,
      message:
        'The level bounds disagree with the pixel edges. Using the explicit layout and level transform without a half-pixel adjustment.',
    })
  }
  return { affine, width, height, dimensions: ['y', 'x'] as const, coordinates: [] }
}
