import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import { readExactly } from '../../source.ts'
import { parseXmlDocument, xmlChild, xmlChildren } from '../../xml.ts'
import { probeHdf5Signature } from '../formats/hdf5.ts'
import { imageDataset, type Level, openHdf5Document } from '../formats/hdf5-reader.ts'
import {
  normalizeScientificRelativeName,
  type ScientificOpenContext,
  type ScientificReader,
} from '../reader.ts'
import { scientificResourceHints } from './shared.ts'

export const bdvReaderDescriptor = Object.freeze({
  id: 'purejsimage/bdv',
  version: '1.0.0',
  format: 'BigDataViewer HDF5',
  extensions: Object.freeze(['bdv', 'h5', 'xml']),
  mediaTypes: Object.freeze(['application/x-bdv']),
  capabilities: Object.freeze({ resources: 'companion-set', datasets: 'multiple', axes: 'ranked' }),
})

const companion = async (context: Readonly<ScientificOpenContext>) => {
  const { primary, companions } = context
  if (primary.source.size > 4_194_304) throw limitExceeded('BigDataViewer XML exceeds 4 MiB')
  const bytes = await readExactly(primary.source, 0, primary.source.size, context)
  const root = parseXmlDocument(new TextDecoder().decode(bytes), {
    maxCharacters: 4_194_304,
    maxElements: 100000,
  })
  const base = xmlChild(root, 'BasePath')
  const sequence = xmlChild(root, 'SequenceDescription')
  const loader = sequence && xmlChild(sequence, 'ImageLoader')
  const file = loader && xmlChild(loader, 'hdf5')
  if (
    root.name !== 'SpimData' ||
    (loader?.attributes.format !== 'bdv.hdf5' && loader?.attributes.format !== 'bdv.hdf5.ulong') ||
    !file ||
    xmlChildren(loader, 'hdf5').length !== 1 ||
    xmlChild(loader, 'partition') ||
    file.attributes.type !== 'relative' ||
    (base && base.attributes.type !== 'relative')
  ) {
    throw unsupportedOperation('BigDataViewer requires one relative bdv.hdf5 image source')
  }
  const dir = base?.text.trim() ?? '.'
  const path = normalizeScientificRelativeName(file.text.trim().replace(/^\.\//, ''))
  const prefix = primary.name?.slice(0, primary.name.lastIndexOf('/') + 1) ?? ''
  const name = normalizeScientificRelativeName(
    prefix + (dir === '.' ? '' : `${normalizeScientificRelativeName(dir)}/`) + path,
  )
  const data = await companions?.resolve({ kind: 'relative-name', name }, context)
  if (!data || data.id === primary.id)
    throw invalidInput(`Missing BigDataViewer HDF5 companion ${name}`)
  return { resource: data, unsignedLong: loader.attributes.format === 'bdv.hdf5.ulong' }
}

export const bdvReader: ScientificReader = Object.freeze({
  descriptor: bdvReaderDescriptor,
  async probe(context: Readonly<ScientificOpenContext>) {
    const { source } = context.primary
    const { leaf, extension, mediaType } = scientificResourceHints(context.primary)
    if (extension === 'xml') {
      const text = new TextDecoder().decode(await source.read(0, 2048, context))
      return {
        confidence:
          /<SpimData[\s>]/.test(text) &&
          /<ImageLoader\s[^>]*format\s*=\s*["']bdv\.hdf5(?:\.ulong)?["']/.test(text)
            ? 1
            : 0,
      }
    }
    if (!/\.bdv(?:\.h5)?$/u.test(leaf) && mediaType !== 'application/x-bdv')
      return { confidence: 0 }
    return { confidence: (await probeHdf5Signature(source, context)) !== undefined ? 0.95 : 0 }
  },
  async open(context: Readonly<ScientificOpenContext>) {
    const { resource, unsignedLong } =
      scientificResourceHints(context.primary).extension === 'xml'
        ? await companion(context)
        : { resource: context.primary, unsignedLong: false }
    return openHdf5Document(
      context,
      bdvReaderDescriptor,
      async (file, options) => {
        let visited = 0
        const groups = async (path: string, pattern: RegExp) => {
          const children = await file.list(path, options)
          visited += children.length
          if (visited > 16384) throw limitExceeded('BigDataViewer enumeration exceeds 16384 links')
          return children
            .filter((link) => link.kind === 'hard' && pattern.test(link.name))
            .map((link) => link.name)
            .sort()
        }
        const entries = []
        for (const time of await groups('/', /^t\d{5,}$/)) {
          for (const setup of await groups(`/${time}`, /^s\d{2,}$/)) {
            const id = `${time}/${setup}`
            const path = `/${id}`
            const names = await groups(path, /^\d+$/)
            if (!names.length) continue
            const levels: Level[] = []
            for (const name of names.sort((a, b) => Number(a) - Number(b))) {
              if (name !== String(levels.length))
                throw invalidInput('Missing BigDataViewer resolution level')
              const object = await file.get(`${path}/${name}/cells`, options)
              if (object?.kind !== 'dataset' || object.metadata.dataspace.rank !== 3)
                throw invalidInput('Expected a Z/Y/X BigDataViewer cells dataset')
              const type = object.metadata.datatype
              if (unsignedLong && (type.kind !== 'integer' || type.signed || type.byteLength !== 8))
                throw invalidInput('BigDataViewer ulong labels must use uint64 cells')
              levels.push({ object, shape: object.metadata.dataspace.dimensions })
            }
            entries.push(imageDataset(file, id, levels, { timepoint: time, setup }, true))
          }
        }
        return entries
      },
      resource,
    )
  },
})
