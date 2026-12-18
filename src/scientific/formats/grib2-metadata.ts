import { invalidInput, unsupportedOperation } from '../../errors.ts'

// WMO GRIB edition 2 signed integers use a separate sign bit.
const signedByte = (value: number) => (value & 0x80 ? -(value & 0x7f) : value)
export const gribSignedShort = (value: number) => (value & 0x8000 ? -(value & 0x7fff) : value)
const signedInt = (value: number) => (value >= 0x80000000 ? -(value - 0x80000000) : value)

function timestamp(section: DataView, offset: number) {
  const year = section.getUint16(offset)
  const month = section.getUint8(offset + 2)
  const day = section.getUint8(offset + 3)
  const hour = section.getUint8(offset + 4)
  const minute = section.getUint8(offset + 5)
  const second = section.getUint8(offset + 6)
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second))
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() + 1 !== month ||
    date.getUTCDate() !== day ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  )
    throw invalidInput('Invalid GRIB2 reference time')
  return date.toISOString()
}

export const gribIdentification = (section: DataView) => {
  return {
    centre: section.getUint16(5),
    subCentre: section.getUint16(7),
    tablesVersion: section.getUint8(9),
    localTablesVersion: section.getUint8(10),
    significanceOfReferenceTime: section.getUint8(11),
    referenceTime: timestamp(section, 12),
  }
}

// Grid definition template 3.0. Keep the direction of the first row and column
// in the coordinate steps. Alternating lines are reversed during decoding.
export const gribGrid = (section: DataView) => {
  if (section.getUint8(5) !== 0 || section.getUint8(10) !== 0 || section.getUint8(11) !== 0)
    throw unsupportedOperation('GRIB2 requires an explicit regular latitude/longitude grid')
  const width = section.getUint32(30)
  const height = section.getUint32(34)
  if (!width || !height || width * height !== section.getUint32(6))
    throw invalidInput('Invalid GRIB2 grid dimensions')
  const gridTemplate = section.getUint16(12)
  const mercator = gridTemplate === 10
  const conic = gridTemplate === 30 || gridTemplate === 31
  if (
    (gridTemplate !== 0 && !mercator && !conic && gridTemplate !== 20) ||
    section.byteLength !== (conic ? 81 : gridTemplate === 20 ? 65 : 72)
  )
    throw unsupportedOperation(
      'Expected regular latitude/longitude or supported projected GRIB2 grid',
    )
  const scanningMode = section.getUint8(gridTemplate === 0 ? 71 : mercator ? 59 : 64)
  if (scanningMode & 15) throw unsupportedOperation('Staggered GRIB2 grids are unsupported')
  if (gridTemplate !== 0) {
    // Projected axes measure distance from the first sample along the grid.
    // Retain its geodetic location and projection parameters independently.
    const latitude = signedInt(section.getUint32(38)) * 1e-6
    const longitude = signedInt(section.getUint32(42)) * 1e-6
    const x = section.getUint32(mercator ? 64 : 55),
      y = section.getUint32(mercator ? 68 : 59)
    if (
      !x ||
      !y ||
      x === 0xffffffff ||
      y === 0xffffffff ||
      Math.abs(latitude) > 90 ||
      Math.abs(longitude) > 360
    )
      throw invalidInput('Invalid projected GRIB2 grid')
    return {
      gridTemplate,
      width,
      height,
      latitude,
      longitude,
      dx: x * (scanningMode & 128 ? -0.001 : 0.001),
      dy: y * (scanningMode & 64 ? 0.001 : -0.001),
      columnMajor: !!(scanningMode & 32),
      alternate: !!(scanningMode & 16),
      scanningMode,
      shapeOfEarth: section.getUint8(14),
      resolutionAndComponentFlags: section.getUint8(46),
      latitudeOfTrueScale: signedInt(section.getUint32(47)) * 1e-6,
      orientation: signedInt(section.getUint32(mercator ? 60 : 51)) * 1e-6,
      ...(mercator ? {} : { projectionCentreFlag: section.getUint8(63) }),
      ...(conic
        ? {
            standardParallels: [
              signedInt(section.getUint32(65)) * 1e-6,
              signedInt(section.getUint32(69)) * 1e-6,
            ],
          }
        : {}),
    }
  }
  const flags = section.getUint8(54)
  if ((flags & 48) !== 48) throw unsupportedOperation('GRIB2 requires explicit grid increments')
  const basic = section.getUint32(38)
  const divisor = section.getUint32(42)
  const unit = basic === 0 ? 1e-6 : basic / divisor
  if (basic === 0xffffffff || (basic && (!divisor || divisor === 0xffffffff)))
    throw invalidInput('Invalid GRIB2 basic angle')
  const latitude = signedInt(section.getUint32(46)) * unit
  const longitude = signedInt(section.getUint32(50)) * unit
  const lastLatitude = signedInt(section.getUint32(55)) * unit
  const lastLongitude = signedInt(section.getUint32(59)) * unit
  const dx = section.getUint32(63) * unit * (scanningMode & 128 ? -1 : 1)
  const dy = section.getUint32(67) * unit * (scanningMode & 64 ? 1 : -1)
  const endX = longitude + dx * (width - 1)
  const endY = latitude + dy * (height - 1)
  if (
    !dx ||
    !dy ||
    Math.abs(dx) > 360 ||
    Math.abs(dy) > 180 ||
    Math.abs(latitude) > 90 ||
    Math.abs(lastLatitude) > 90 ||
    Math.abs(longitude) > 360 ||
    Math.abs(lastLongitude) > 360 ||
    Math.abs(endY) > 90 + unit ||
    Math.abs(endX - longitude) > 360 + unit
  )
    throw invalidInput('Invalid GRIB2 latitude/longitude extent')

  const columnMajor = (scanningMode & 32) !== 0
  const alternate = (scanningMode & 16) !== 0
  // Some producers specify the opposite corner, others the final scanned point.
  const delta = (a: number, b: number) => Math.abs(a - b - 360 * Math.round((a - b) / 360))
  const tolerance = (step: number, length: number) =>
    Math.min(Math.abs(step) / 4, (unit * (length + 1)) / 2) + 1e-9
  if (
    (delta(lastLongitude, endX) > tolerance(dx, width) &&
      !(
        alternate &&
        !columnMajor &&
        height % 2 === 0 &&
        delta(lastLongitude, longitude) <= unit
      )) ||
    (Math.abs(lastLatitude - endY) > tolerance(dy, height) &&
      !(alternate && columnMajor && width % 2 === 0 && Math.abs(lastLatitude - latitude) <= unit))
  )
    throw invalidInput('GRIB2 grid endpoints disagree with scan direction or increments')
  return {
    gridTemplate,
    width,
    height,
    dx,
    dy,
    longitude,
    latitude,
    lastLongitude,
    lastLatitude,
    columnMajor,
    alternate,
    scanningMode,
    shapeOfEarth: section.getUint8(14),
    resolutionAndComponentFlags: flags,
  }
}

// Code table 4.4. Calendar increments require calendar-specific arithmetic.
const timeUnits = new Map([
  [0, 60],
  [1, 3600],
  [2, 86400],
  [10, 10800],
  [11, 21600],
  [12, 43200],
  [13, 1],
])
const surfaceUnits = new Map([
  [100, 'Pa'],
  [102, 'm'],
  [103, 'm'],
  [106, 'm'],
  [160, 'm'],
])

const surface = (section: DataView, pos: number) => {
  const type = section.getUint8(pos)
  if (type === 255) return null
  const factor = section.getUint8(pos + 1)
  const scaled = section.getUint32(pos + 2)
  const unit = surfaceUnits.get(type)
  const value =
    factor === 255 || scaled === 0xffffffff ? null : signedInt(scaled) * 10 ** -signedByte(factor)
  return { type, value, ...(unit ? { unit } : {}) }
}

// Templates 4.0, 4.1 and 4.8 share the first 34 octets.
export const gribProduct = (section: DataView, length: number, referenceTime: string) => {
  const template = section.getUint16(7)
  if (template > 1 && template !== 8)
    throw unsupportedOperation('Unsupported GRIB2 product template')
  const coordinateCount = section.getUint16(5)
  if (length !== (template === 1 ? 37 : template === 8 ? 58 : 34) + 4 * coordinateCount)
    throw invalidInput('Invalid GRIB2 product definition length')
  const forecastTimeUnit = section.getUint8(17)
  const seconds = timeUnits.get(forecastTimeUnit)
  if (!seconds) throw unsupportedOperation('Unsupported GRIB2 forecast time unit')
  const forecastTime = signedInt(section.getUint32(18))
  const valid = new Date(Date.parse(referenceTime) + seconds * forecastTime * 1000)
  if (
    !Number.isFinite(valid.getTime()) ||
    valid.getUTCFullYear() > 9999 ||
    valid.getUTCFullYear() < 1
  )
    throw invalidInput('Invalid GRIB2 forecast time')
  if (template === 8 && section.getUint8(41) !== 1)
    throw unsupportedOperation('GRIB2 requires one statistical time range')
  const interval =
    template === 8
      ? {
          endTime: timestamp(section, 34),
          missingInProcess: section.getUint32(42),
          statisticalProcess: section.getUint8(46),
          incrementType: section.getUint8(47),
          durationUnit: section.getUint8(48),
          duration: section.getUint32(49),
          incrementUnit: section.getUint8(53),
          increment: section.getUint32(54),
        }
      : undefined
  return {
    productDefinitionTemplateNumber: template,
    parameterCategory: section.getUint8(9),
    parameterNumber: section.getUint8(10),
    generatingProcess: section.getUint8(11),
    coordinateCount,
    forecastTimeUnit,
    forecastTime,
    validTime: interval?.endTime ?? valid.toISOString(),
    ...(interval ? { interval } : {}),
    firstFixedSurface: surface(section, 22),
    secondFixedSurface: surface(section, 28),
    ...(template === 1
      ? {
          ensemble: {
            type: section.getUint8(34),
            perturbationNumber: section.getUint8(35),
            size: section.getUint8(36),
          },
        }
      : {}),
  }
}
