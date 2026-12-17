import { createHdf5ContainerReader } from '../formats/hdf5-reader.ts'
export const imsReader = createHdf5ContainerReader(
  'ims',
  'Imaris IMS',
  ['ims'],
  ['application/x-imaris'],
)
export const imsReaderDescriptor = imsReader.descriptor
