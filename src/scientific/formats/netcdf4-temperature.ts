import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { type Hdf5Attribute, hdf5StringAttributeValue } from './hdf5-attributes.ts'
import { openHdf5File } from './hdf5-file.ts'
import { hdf5SampleType } from './hdf5-raster.ts'
import { attributeMap } from './hdf5-reader.ts'
import { netcdf4AttributeNumbers as numbers } from './netcdf4-cf.ts'
import type { ScientificOpenContext } from '../reader.ts'
import type { NormalizedScientificPlaneReadRequest } from '../dataset.ts'

function text(attributes: ReadonlyMap<string, Hdf5Attribute>, key: string) {
  const item = attributes.get(key)
  return item && hdf5StringAttributeValue(item)
}

function temperatureProfile(attrs: ReadonlyMap<string, Hdf5Attribute>) {
  if (/^S3[AB]_SL_2_LST_/.test(text(attrs, 'product_name') ?? ''))
    return {
      product: 'sentinel3-slstr-lst',
      path: '/LST',
      dimensions: ['rows', 'columns'],
      units: 'K',
      fill: -32768,
      lower: -32767,
      upper: 32767,
    } as const
  if (
    text(attrs, 'platform') === 'NOAA-20' &&
    text(attrs, 'instrument') === 'VIIRS' &&
    text(attrs, 'title') === 'LST'
  )
    return {
      product: 'viirs-lst',
      path: '/LST',
      dimensions: ['Rows', 'Columns'],
      units: 'Kelvin',
      fill: -32768,
      lower: 2600,
      upper: 28600,
    } as const
  if (
    text(attrs, 'platform_ID') === 'G16' &&
    /^OR_ABI-L2-CMIPC-M6C13_G16_/.test(text(attrs, 'dataset_name') ?? '')
  )
    return {
      product: 'goes-abi-c13',
      path: '/CMI',
      dimensions: ['y', 'x'],
      units: 'K',
      fill: -1,
      lower: 0,
      upper: 4095,
    } as const
  throw unsupportedOperation(
    'Expected Sentinel-3 SLSTR LST, NOAA-20 VIIRS LST or GOES-16 ABI CMIPC channel 13',
  )
}

export async function readNetcdf4Temperature(
  context: Readonly<ScientificOpenContext>,
  region: Pick<NormalizedScientificPlaneReadRequest, 'x' | 'y' | 'width' | 'height'>,
) {
  const { signal } = context
  throwIfAborted(signal)
  const { x, y, width, height } = region
  const size = width * height
  if (size > 1048576) throw limitExceeded('Temperature window exceeds 1,048,576 pixels')
  const file = await openHdf5File(context.primary.source, signal ? { signal } : {})
  try {
    const attrs = await attributeMap(
      file,
      '/',
      ['product_name', 'platform', 'instrument', 'title', 'platform_ID', 'dataset_name'],
      context,
    )
    const profile = temperatureProfile(attrs)
    const { product, path, dimensions, fill, lower, upper } = profile
    const v = await file.get(path, context)
    if (v?.kind !== 'dataset') throw invalidInput('Missing satellite temperature array')
    const { dataspace, datatype, fillValue } = v.metadata
    const [sourceHeight, sourceWidth] = dataspace.dimensions
    if (
      dataspace.rank !== 2 ||
      !sourceWidth ||
      !sourceHeight ||
      datatype.kind !== 'integer' ||
      hdf5SampleType(datatype) !== 'int16' ||
      datatype.byteOrder !== 'little-endian'
    )
      throw unsupportedOperation('Expected a 2D packed int16 temperature array')
    if (x + width > sourceWidth || y + height > sourceHeight)
      throw invalidInput('Temperature window is outside the array')
    const a = await attributeMap(
      file,
      path,
      [
        'units',
        'standard_name',
        'DIMENSION_LIST',
        '_FillValue',
        'scale_factor',
        'add_offset',
        '_Unsigned',
        'valid_range',
        'valid_min',
        'valid_max',
        'missing_value',
      ],
      context,
    )
    const refs = a.get('DIMENSION_LIST')?.dimensionScales
    for (const [axis, name] of dimensions.entries()) {
      const key = `/${name}`
      const scale = await file.get(key, context)
      if (
        scale?.kind !== 'dataset' ||
        refs?.length !== 2 ||
        refs[axis] !== scale.address ||
        scale.metadata.dataspace.rank !== 1 ||
        scale.metadata.dataspace.dimensions[0] !== dataspace.dimensions[axis] ||
        text(await attributeMap(file, key, ['CLASS'], context), 'CLASS') !== 'DIMENSION_SCALE'
      )
        throw invalidInput('Temperature axes disagree with NetCDF dimension references')
    }
    const scale = numbers(a, 'scale_factor', 1)?.[0],
      offset = numbers(a, 'add_offset', 1)?.[0]
    const range = numbers(a, 'valid_range', 2)
    const min = numbers(a, 'valid_min', 1)?.[0],
      max = numbers(a, 'valid_max', 1)?.[0]
    const unsigned = text(a, '_Unsigned')
    if (
      text(a, 'units') !== profile.units ||
      !scale ||
      !(scale > 0) ||
      !Number.isFinite(scale) ||
      offset === undefined ||
      !Number.isFinite(offset) ||
      (range && (min !== undefined || max !== undefined)) ||
      (range?.[0] ?? min) !== lower ||
      (range?.[1] ?? max) !== upper ||
      numbers(a, '_FillValue', 1)?.[0] !== fill ||
      a.has('missing_value') ||
      (fillValue.value &&
        (fillValue.value.byteLength !== 2 ||
          new DataView(fillValue.value.buffer, fillValue.value.byteOffset, 2).getInt16(0, true) !==
            fill)) ||
      (product === 'goes-abi-c13'
        ? unsigned !== 'true' || text(a, 'standard_name') !== 'toa_brightness_temperature'
        : unsigned !== undefined) ||
      (product === 'sentinel3-slstr-lst' && text(a, 'standard_name') !== 'surface_temperature')
    )
      throw unsupportedOperation('Unexpected temperature calibration or validity metadata')
    const raw = new Int16Array(size),
      valid = new Uint8Array(size),
      values = new Float32Array(size)
    let count = 0
    for await (const block of file.readDataset(
      path,
      { start: [y, x], shape: [height, width] },
      context,
    )) {
      const [top, left] = block.start,
        [h, w] = block.shape
      if (
        top === undefined ||
        left === undefined ||
        !h ||
        !w ||
        block.data.byteLength !== w * h * 2 ||
        top < y ||
        left < x ||
        top + h > y + height ||
        left + w > x + width
      )
        throw invalidInput('Unexpected temperature hyperslab')
      const view = new DataView(block.data.buffer, block.data.byteOffset, block.data.length)
      for (let j = 0; j < h; j++) {
        const start = (top + j - y) * width + left - x
        for (let i = 0; i < w; i++) {
          const dn = view.getInt16((j * w + i) * 2, true)
          raw[start + i] = dn
          // GOES stores unsigned codes in int16. Only 0..4095 are valid.
          const ok = dn !== fill && dn >= lower && dn <= upper
          valid[start + i] = ok ? 1 : 0
          values[start + i] = ok ? dn * scale + offset : NaN
        }
      }
      count += w * h
    }
    if (count !== size) throw invalidInput('Incomplete temperature window')
    return {
      product,
      sourceWidth,
      sourceHeight,
      unit: 'K' as const,
      rawNoData: fill,
      raw,
      valid,
      values,
      scale,
      offset,
    }
  } finally {
    file.close()
  }
}
