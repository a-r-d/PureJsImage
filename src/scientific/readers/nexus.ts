import { createHdf5ContainerReader } from '../formats/hdf5-reader.ts'
export const nexusReader = createHdf5ContainerReader(
  'nexus',
  'NeXus NXdata',
  ['nxs', 'nx5', 'nexus'],
  ['application/x-nexus'],
)
export const nexusReaderDescriptor = nexusReader.descriptor
