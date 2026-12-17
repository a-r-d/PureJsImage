import { createHdf5ContainerReader } from '../formats/hdf5-reader.ts'
export const netcdf4Reader = createHdf5ContainerReader(
  'netcdf4',
  'NetCDF-4',
  ['nc', 'nc4', 'netcdf'],
  ['application/x-netcdf'],
)
export const netcdf4ReaderDescriptor = netcdf4Reader.descriptor
