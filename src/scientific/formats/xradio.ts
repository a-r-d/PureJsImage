import { combineAbortSignals, throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { parseZarrArrayMetadata, type ZarrArrayMetadata, type ZarrStore } from '../../zarr/core.ts'
import { type AstroRegion, type AstroSource, validateAstroRegion } from '../astronomy/frame.ts'
import type { ScientificAxisDescriptor } from '../dataset.ts'
import type { ScientificOpenContext } from '../reader.ts'
import { type AstroZarrLimits, openSkyStore } from './astro-zarr.ts'
import { arrayUnit, readSkyAxes } from './astro-zarr-coordinates.ts'

export interface XradioPlane extends AstroSource {
  /** Major FWHM, minor FWHM and position angle in radians, when supplied. */
  readonly beam?: { major: number; minor: number; pa: number }
}
export interface XradioImage {
  readonly axes: readonly ScientificAxisDescriptor[]
  readonly variable: string
  readonly unit?: string
  readonly coordinateSystem: Readonly<Record<string, unknown>>
  plane(selection: {
    time: number
    frequency: number
    polarization: number
    signal?: AbortSignal
  }): Promise<XradioPlane>
  close(): Promise<void>
}
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
function field(value: unknown, prefix: string) {
  if (
    typeof value !== 'string' ||
    !(value === prefix || value.startsWith(`${prefix}_`)) ||
    !/^[A-Z0-9_]+$/u.test(value)
  )
    throw unsupportedOperation('Invalid XRADIO variable name')
  return value
}
const dims = ['time', 'frequency', 'polarization', 'l', 'm']
function equal(values: unknown, expected: readonly unknown[]) {
  return (
    Array.isArray(values) &&
    values.length === expected.length &&
    expected.every((value, i) => value === values[i])
  )
}

async function flagArray(
  store: ZarrStore,
  path: string,
  image: ZarrArrayMetadata,
  signal?: AbortSignal,
) {
  const raw = await store.readJson(`${path}/.zarray`, signal)
  const attrs = await store.readJson(`${path}/.zattrs`, signal)
  if (
    !object(raw) ||
    raw.dtype !== '|b1' ||
    raw.zarr_format !== 2 ||
    !equal(raw.shape, image.shape) ||
    !object(attrs) ||
    attrs.type !== 'flag' ||
    !equal(attrs._ARRAY_DIMENSIONS, dims) ||
    (raw.fill_value !== null && typeof raw.fill_value !== 'boolean')
  )
    throw unsupportedOperation('Expected XRADIO per-pixel boolean flags')
  return parseZarrArrayMetadata(
    { ...raw, dtype: '|u1', fill_value: raw.fill_value === true ? 1 : 0 },
    path,
  )
}

async function beamArray(
  store: ZarrStore,
  path: string,
  image: ZarrArrayMetadata,
  signal?: AbortSignal,
) {
  const beam = await store.openArray(path, signal)
  if (
    beam.dataType !== 'float64' ||
    arrayUnit(beam) !== 'rad' ||
    beam.attributes.type !== 'beam_fit_params_sky' ||
    !equal(beam.dimensionNames, [...dims.slice(0, 3), 'beam_params_label']) ||
    !equal(beam.shape, [...image.shape.slice(0, 3), 3])
  )
    throw unsupportedOperation('Expected XRADIO Gaussian beam parameters in radians')
  // Fixed UTF-32 label vector, read as the same single 60-byte chunk.
  const raw = await store.readJson('beam_params_label/.zarray', signal)
  if (
    !object(raw) ||
    raw.zarr_format !== 2 ||
    raw.dtype !== '<U5' ||
    !equal(raw.shape, [3]) ||
    !equal(raw.chunks, [3]) ||
    raw.filters !== null
  )
    throw unsupportedOperation('Unsupported XRADIO beam labels')
  const labels = parseZarrArrayMetadata(
    { ...raw, dtype: '|u1', shape: [60], chunks: [60], fill_value: 0 },
    'beam_params_label',
  )
  const bytes = await store.readRegion(labels, [0], [60], signal)
  const expected = 'majorminorpa'.padEnd(15, '\0')
  if (!bytes.every((value, i) => value === (i % 4 === 0 ? expected.charCodeAt(i / 4) : 0)))
    throw invalidInput('Expected XRADIO major, minor, pa labels')
  return beam
}

export async function readXradio(
  context: Readonly<ScientificOpenContext>,
  groupName: string,
  limits: AstroZarrLimits,
): Promise<XradioImage> {
  const { signal } = context
  const { store, format, group } = await openSkyStore(context, limits)
  try {
    const groups = group.data_groups
    const roles = object(groups) && Object.hasOwn(groups, groupName) ? groups[groupName] : undefined
    const coordinateSystem = group.coordinate_system_info
    if (
      format !== 2 ||
      group.schema_version !== '0.0.4' ||
      group.type !== 'image_dataset' ||
      !object(roles) ||
      !object(coordinateSystem)
    )
      throw unsupportedOperation('Expected an XRADIO 0.0.4 sky group in Zarr v2')
    const variable = field(roles.sky, 'SKY')
    const image = await store.openArray(variable, signal)
    if (
      !equal(image.dimensionNames, dims) ||
      image.attributes.type !== 'sky' ||
      (image.dataType !== 'float32' && image.dataType !== 'float64')
    )
      throw unsupportedOperation('Expected time, frequency, polarization, l, m sky brightness')
    const { axes } = await readSkyAxes(store, image, limits, signal)
    if (axes.some((a) => a.coordinates.type !== (a.id === 'polarization' ? 'labels' : 'lookup')))
      throw invalidInput('Missing XRADIO coordinates')
    const unit = arrayUnit(image)
    const flag = image.attributes.flag ?? roles.flag
    if (roles.flag !== undefined && flag !== roles.flag)
      throw invalidInput('Conflicting XRADIO flags')
    const flags =
      flag === undefined ? undefined : await flagArray(store, field(flag, 'FLAG'), image, signal)
    const name = image.attributes.beam_fit_params
    const beams =
      name === undefined
        ? undefined
        : await beamArray(store, field(name, 'BEAM_FIT_PARAMS'), image, signal)
    const lifetime = new AbortController()
    const width = image.shape[3] ?? 0,
      height = image.shape[4] ?? 0
    const f32 = image.dataType === 'float32'
    return {
      axes,
      variable,
      coordinateSystem,
      ...(unit === undefined ? {} : { unit }),
      async plane(selection) {
        const signal = combineAbortSignals(lifetime.signal, selection.signal)
        throwIfAborted(signal)
        const fixed = [selection.time, selection.frequency, selection.polarization]
        if (fixed.some((v, i) => !Number.isSafeInteger(v) || v < 0 || v >= (image.shape[i] ?? 0)))
          throw invalidInput('XRADIO plane index outside cube')
        let beam: XradioPlane['beam']
        if (beams) {
          const bytes = await store.readRegion(beams, [...fixed, 0], [1, 1, 1, 3], signal)
          const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
          const major = view.getFloat64(0),
            minor = view.getFloat64(8),
            pa = view.getFloat64(16)
          if (![major, minor, pa].every(Number.isFinite) || major < minor || minor <= 0)
            throw invalidInput('Invalid XRADIO beam')
          beam = { major, minor, pa }
        }
        return {
          width,
          height,
          ...(beam ? { beam } : {}),
          async read(region: AstroRegion, requested?: AbortSignal) {
            const active = combineAbortSignals(lifetime.signal, requested)
            throwIfAborted(active)
            validateAstroRegion(region, width, height)
            const count = region.width * region.height
            if (count > limits.maxRegionBytes / (f32 ? 10 : 18))
              throw limitExceeded('XRADIO plane exceeds maxRegionBytes')
            const start = [...fixed, region.x, region.y],
              shape = [1, 1, 1, region.width, region.height]
            const bytes = await store.readRegion(image, start, shape, active)
            const bad = flags ? await store.readRegion(flags, start, shape, active) : undefined
            throwIfAborted(active)
            const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
            const data = f32 ? new Float32Array(count) : new Float64Array(count)
            const mask = new Uint8Array(count)
            for (let x = 0; x < region.width; x++)
              for (let y = 0; y < region.height; y++) {
                const i = x * region.height + y,
                  j = y * region.width + x
                const value = f32 ? view.getFloat32(4 * i) : view.getFloat64(8 * i)
                data[j] = value
                mask[j] = !bad?.[i] && Number.isFinite(value) ? 1 : 0
              }
            return { width: region.width, height: region.height, data, mask }
          },
        }
      },
      async close() {
        lifetime.abort()
        await store.close()
      },
    }
  } catch (error) {
    await store.close()
    throw error
  }
}
