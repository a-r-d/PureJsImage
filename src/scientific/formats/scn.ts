import { throwIfAborted } from '../../abort.ts'
import { invalidInput, unsupportedOperation } from '../../errors.ts'
import type { TiffDirectory, TiffDocument } from '../../tiff/types.ts'
import {
  parseXmlDocument,
  type XmlElement,
  xmlChild,
  xmlChildren,
  xmlLocalName,
} from '../../xml.ts'
import type { ScientificAxisEntryDescriptor } from '../dataset.ts'
import type { ScientificOpenContext } from '../reader.ts'
import { probeSlideXml } from './slide-tiff-probe.ts'

const descriptionLimit = 4 * 1024 * 1024

const scnNamespace = (root: XmlElement) => {
  if (xmlLocalName(root.name) !== 'scn') return undefined
  const prefix = root.name.indexOf(':')
  const uri = root.attributes[prefix < 0 ? 'xmlns' : `xmlns:${root.name.slice(0, prefix)}`]
  return uri === 'http://www.leica-microsystems.com/scn/2010/03/10' ||
    uri === 'http://www.leica-microsystems.com/scn/2010/10/01'
    ? uri
    : undefined
}

export const hasScnSignature = async (context: Readonly<ScientificOpenContext>) => {
  const root = await probeSlideXml(context, descriptionLimit)
  return root !== undefined && scnNamespace(root) !== undefined
}

const child = (element: XmlElement, name: string): XmlElement => {
  const matches = xmlChildren(element, name)
  if (matches.length !== 1 || !matches[0])
    throw invalidInput(`Leica SCN requires exactly one ${name} in ${element.name}`)
  return matches[0]
}

const integer = (element: XmlElement, key: string, min = 0) => {
  const raw = element.attributes[key]
  const value = Number(raw)
  if (!raw || !/^\d+$/u.test(raw) || !Number.isSafeInteger(value) || value < min)
    throw invalidInput(`Invalid Leica SCN ${element.name} attribute ${key}`)
  return value
}

const channelEntries = (settings: XmlElement | undefined, count: number) => {
  const channels = settings && xmlChild(settings, 'channelSettings')
  const entries = new Map<number, ScientificAxisEntryDescriptor>()
  if (channels) {
    for (const channel of xmlChildren(channels, 'channel')) {
      const index = integer(channel, 'index')
      if (entries.has(index) || index >= count)
        throw invalidInput('Leica SCN channel settings disagree with the pixel grid')
      const name = channel.attributes.name?.trim()
      const rgb = channel.attributes.rgb
      entries.set(index, {
        ...(name ? { name } : {}),
        ...(rgb && /^#[a-fA-F\d]{6}$/u.test(rgb)
          ? { color: Number.parseInt(rgb.slice(1), 16) }
          : {}),
      })
    }
  }
  return Array.from({ length: count }, (_, i) => ({ id: `channel-${i}`, ...entries.get(i) }))
}

const validateStorage = async (
  directory: TiffDirectory,
  context: Readonly<ScientificOpenContext>,
) => {
  const { compression, photometric, samplesPerPixel, bitsPerSample } = directory
  const bits = bitsPerSample[0]
  const grayscale = samplesPerPixel === 1 && photometric === 1
  const rgb =
    samplesPerPixel === 3 && (photometric === 2 || (photometric === 6 && compression === 7))
  if (
    !directory.tiled ||
    directory.planar ||
    !(grayscale || rgb) ||
    ![1, 5, 7, 8, 32946, 32773].includes(compression) ||
    (bits !== 8 && (bits !== 16 || compression === 7)) ||
    bitsPerSample.some((value) => value !== bits) ||
    directory.sampleFormats.some((format) => format !== 1)
  )
    throw unsupportedOperation(
      'Leica SCN requires supported tiled, chunky unsigned RGB or grayscale pixels',
    )
  const orientation = await directory.getTag(274, {
    maxBytes: 8,
    ...(context.signal === undefined ? {} : { signal: context.signal }),
  })
  if (
    orientation &&
    (orientation.kind !== 'numbers' ||
      orientation.values.length !== 1 ||
      orientation.values[0] !== 1)
  )
    throw unsupportedOperation('Leica SCN requires top-left TIFF orientation')
}

// Canonical order in each level is Z then channel, independent of both the
// TIFF directory chain and the order of dimension elements in the XML.
const readGrid = async (
  pixels: XmlElement,
  directories: readonly TiffDirectory[],
  used: Set<number>,
  context: Readonly<ScientificOpenContext>,
) => {
  const dimensions = xmlChildren(pixels, 'dimension')
  const hasChannel = dimensions[0]?.attributes.c !== undefined
  const hasDepth = dimensions[0]?.attributes.z !== undefined
  const planes = []
  let channels = 1
  let depth = 1
  let levelCount = 1
  let first: TiffDirectory | undefined
  for (const dimension of dimensions) {
    throwIfAborted(context.signal)
    if (
      (dimension.attributes.c !== undefined) !== hasChannel ||
      (dimension.attributes.z !== undefined) !== hasDepth ||
      Object.keys(dimension.attributes).some(
        (key) => !['ifd', 'r', 'c', 'z', 'sizeX', 'sizeY'].includes(key),
      )
    )
      throw unsupportedOperation('Ambiguous or unsupported Leica SCN dimension coordinates')
    const ifd = integer(dimension, 'ifd')
    const directory = directories[ifd]
    if (!directory || used.has(ifd)) throw invalidInput(`Missing or repeated Leica SCN IFD ${ifd}`)
    used.add(ifd)
    if (
      integer(dimension, 'sizeX', 1) !== directory.width ||
      integer(dimension, 'sizeY', 1) !== directory.height
    )
      throw invalidInput(`Leica SCN dimension does not match IFD ${ifd}`)
    await validateStorage(directory, context)
    first ??= directory
    if (
      directory.bitsPerSample[0] !== first.bitsPerSample[0] ||
      directory.samplesPerPixel !== first.samplesPerPixel
    )
      throw unsupportedOperation('Leica SCN pixel format changes within one image')
    const level = integer(dimension, 'r')
    const c = hasChannel ? integer(dimension, 'c') : 0
    const z = hasDepth ? integer(dimension, 'z') : 0
    channels = Math.max(channels, c + 1)
    depth = Math.max(depth, z + 1)
    levelCount = Math.max(levelCount, level + 1)
    planes.push({ level, c, z, ifd, width: directory.width, height: directory.height })
  }
  if (!first) throw invalidInput('Leica SCN image has no dimensions')
  if (planes.length !== channels * depth * levelCount)
    throw unsupportedOperation(
      'Leica SCN requires a complete zero-based resolution, channel and Z grid',
    )
  planes.sort((a, b) => a.level - b.level || a.z - b.z || a.c - b.c)
  const levels: { width: number; height: number; ifds: number[] }[] = []
  for (const [index, plane] of planes.entries()) {
    const { level, z, c, ifd, width, height } = plane
    if ((level * depth + z) * channels + c !== index)
      throw invalidInput('Repeated or missing Leica SCN plane coordinates')
    const previous = levels[level - 1]
    if (
      previous &&
      (width > previous.width ||
        height > previous.height ||
        (width === previous.width && height === previous.height))
    )
      throw invalidInput('Leica SCN levels must decrease in size')
    levels[level] ??= { width, height, ifds: [] }
    const current = levels[level]
    if (current.width !== width || current.height !== height)
      throw invalidInput('Inconsistent Leica SCN plane dimensions in one level')
    current.ifds.push(ifd)
  }
  if (
    integer(pixels, 'sizeX', 1) !== levels[0]?.width ||
    integer(pixels, 'sizeY', 1) !== levels[0]?.height
  )
    throw invalidInput('Leica SCN pixels do not match the base resolution')
  return { channels, depth, levels, rgb: first.samplesPerPixel === 3, bits: first.bitsPerSample[0] }
}

export const readScnCollection = async (
  document: TiffDocument,
  context: Readonly<ScientificOpenContext>,
) => {
  const first = document.topLevelDirectories[0]
  if (!first?.tiled) throw unsupportedOperation('Leica SCN requires a tiled first IFD')
  const description = await first.getTag(270, {
    maxBytes: descriptionLimit,
    ...(context.signal === undefined ? {} : { signal: context.signal }),
  })
  if (description?.kind !== 'ascii') throw invalidInput('Leica SCN needs an ASCII ImageDescription')
  const root = parseXmlDocument(description.value)
  const namespace = scnNamespace(root)
  if (!namespace) throw unsupportedOperation('Unsupported Leica SCN XML namespace or root')
  const collection = child(root, 'collection')
  const sizeX = integer(collection, 'sizeX', 1)
  const sizeY = integer(collection, 'sizeY', 1)
  const used = new Set<number>()
  const regions = []
  const macros = []
  for (const [index, image] of xmlChildren(collection, 'image').entries()) {
    const physical = child(image, 'view')
    const view = {
      sizeX: integer(physical, 'sizeX', 1),
      sizeY: integer(physical, 'sizeY', 1),
      offsetX: integer(physical, 'offsetX'),
      offsetY: integer(physical, 'offsetY'),
      spacingZ: physical.attributes.spacingZ === undefined ? 0 : integer(physical, 'spacingZ'),
    }
    const macro =
      view.offsetX === 0 && view.offsetY === 0 && view.sizeX === sizeX && view.sizeY === sizeY
    const id: string = macro
      ? macros.length === 0
        ? 'macro'
        : `macro-${macros.length}`
      : `region-${regions.length}`
    const grid = await readGrid(child(image, 'pixels'), document.topLevelDirectories, used, context)
    const settings = xmlChild(image, 'scanSettings')
    const illumination = settings && xmlChild(settings, 'illuminationSettings')
    const objective = settings && xmlChild(settings, 'objectiveSettings')
    const entry = {
      ...grid,
      index,
      view,
      macro,
      id,
      name: image.attributes.name?.trim() || id,
      entries: grid.channels > 1 ? channelEntries(settings, grid.channels) : undefined,
      illumination: illumination && xmlChild(illumination, 'illuminationSource')?.text.trim(),
      objective: objective && xmlChild(objective, 'objective')?.text.trim(),
    }
    if (macro) macros.push(entry)
    else regions.push(entry)
  }
  if (!used.size) throw invalidInput('Leica SCN collection has no images')
  return {
    images: [...regions, ...macros],
    metadata: { namespace, sizeX, sizeY, name: collection.attributes.name ?? '' },
  }
}

export type ScnImage = Awaited<ReturnType<typeof readScnCollection>>['images'][number]
