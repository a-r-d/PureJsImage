import { invalidInput } from '../../errors.ts'
import { createHdf5ContainerReader, openHdf5Document } from '../formats/hdf5-reader.ts'
import { netcdf4CFVariables } from '../formats/netcdf4-cf.ts'
import type { ScientificOpenContext, ScientificReader } from '../reader.ts'

export const netcdf4Reader = createHdf5ContainerReader(
  'netcdf4',
  'NetCDF-4',
  ['nc', 'nc4', 'netcdf'],
  ['application/x-netcdf'],
)
export const netcdf4ReaderDescriptor = netcdf4Reader.descriptor

export interface Netcdf4ReaderOptions {
  /** Read dimension scales, apply CF packing and replace declared missing values with NaN. */
  readonly decodeCF?: boolean
  /** Maximum number of coordinate values read at open. Defaults to 65,536. */
  readonly maxCoordinateValues?: number
}

export const createNetcdf4Reader = (
  options: Readonly<Netcdf4ReaderOptions> = {},
): ScientificReader => {
  const maximum = options.maxCoordinateValues ?? 65_536
  if (!Number.isSafeInteger(maximum) || maximum < 1)
    throw invalidInput('NetCDF-4 maxCoordinateValues must be a positive integer')
  if (options.decodeCF === undefined || options.decodeCF === false) return netcdf4Reader
  if (options.decodeCF !== true) throw invalidInput('NetCDF-4 decodeCF must be a boolean')
  // Tile and analysis caches key by the reader version and variable path. Raw
  // and decoded values can have the same sample type but different contents.
  const descriptor = Object.freeze({
    ...netcdf4ReaderDescriptor,
    version: `${netcdf4ReaderDescriptor.version}+cf`,
    capabilities: Object.freeze({ ...netcdf4ReaderDescriptor.capabilities, decodeCF: true }),
  })
  return Object.freeze({
    ...netcdf4Reader,
    descriptor,
    open(context: Readonly<ScientificOpenContext>) {
      return openHdf5Document(context, descriptor, (file, readOptions) =>
        netcdf4CFVariables(file, context.primary.id, maximum, readOptions),
      )
    },
  })
}
