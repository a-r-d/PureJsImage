import { createHdf5ContainerReader } from '../formats/hdf5-reader.ts'

export {
  type Hdf5Attribute,
  hdf5FloatAttributeValue,
  hdf5IntegerAttributeValue,
  hdf5StringAttributeValue,
} from '../formats/hdf5-attributes.ts'
export type { Hdf5DatasetMetadata, Hdf5Dataspace, Hdf5Datatype } from '../formats/hdf5-dataset.ts'
export {
  type Hdf5Block,
  type Hdf5DatasetObject,
  type Hdf5File,
  type Hdf5Object,
  type Hdf5OpenOptions,
  type Hdf5Selection,
  openHdf5File,
} from '../formats/hdf5-file.ts'
export type { Hdf5Link } from '../formats/hdf5-object.ts'

export const hdf5Reader = createHdf5ContainerReader(
  'hdf5',
  'HDF5',
  ['h5', 'hdf5', 'hdf', 'he5'],
  ['application/x-hdf5', 'application/x-hdf'],
)
export const hdf5ReaderDescriptor = hdf5Reader.descriptor
