import { throwIfAborted } from '../../abort.ts'
import { type BaselineJpeg, parseBaselineJpeg } from '../../codecs/jpeg-baseline.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import type { TiffDirectory, TiffDocument } from '../../tiff/types.ts'
import { parseXmlDocument, type XmlElement, xmlChildren } from '../../xml.ts'
import type { ScientificOpenContext } from '../reader.ts'
import { probeSlideXml } from './slide-tiff-probe.ts'

const descriptionLimit = 4 * 1024 * 1024
export const philipsRegionPixels = 16_777_216

const philipsRoot = (root: XmlElement) =>
  root.name === 'DataObject' && root.attributes.ObjectType === 'DPUfsImport'

export const hasPhilipsSignature = async (context: Readonly<ScientificOpenContext>) => {
  const root = await probeSlideXml(context, descriptionLimit, 'Philips')
  return root !== undefined && philipsRoot(root)
}

const attribute = (node: XmlElement, name: string) => {
  const matches = xmlChildren(node, 'Attribute').filter((item) => item.attributes.Name === name)
  if (matches.length > 1) throw invalidInput(`Duplicate Philips ${name}`)
  return matches[0]
}

const objects = (parent: XmlElement, name: string, type: string) => {
  const container = attribute(parent, name)
  const arrays = container && xmlChildren(container, 'Array')
  if (arrays?.length !== 1 || !arrays[0]) throw invalidInput(`Invalid Philips ${name}`)
  const values = xmlChildren(arrays[0], 'DataObject')
  if (!values.length || values.some((node) => node.attributes.ObjectType !== type))
    throw invalidInput(`Invalid Philips ${type} list`)
  return values
}

const integer = (node: XmlElement, name: string) => {
  const text = attribute(node, name)?.text.trim()
  const value = Number(text)
  if (!text || !/^\d+$/u.test(text) || !Number.isSafeInteger(value))
    throw invalidInput(`Invalid Philips ${name}`)
  return value
}

const spacing = (node: XmlElement) => {
  // Philips uses quoted DICOM row spacing then column spacing in millimetres.
  const pair = attribute(node, 'DICOM_PIXEL_SPACING')
    ?.text.trim()
    .match(/^"([0-9.eE+-]+)"\s+"([0-9.eE+-]+)"$/u)
  const x = Number(pair?.[2]) * 1000
  const y = Number(pair?.[1]) * 1000
  if (!Number.isFinite(x) || !Number.isFinite(y) || x <= 0 || y <= 0)
    throw invalidInput('Invalid Philips DICOM_PIXEL_SPACING')
  return { x, y }
}

const representation = (node: XmlElement) => {
  const position = attribute(node, 'PIIM_DP_PIXEL_DATA_REPRESENTATION_POSITION')?.text.trim()
  if (position && !/^"0(?:\.0+)?"\s+"0(?:\.0+)?"\s+"0(?:\.0+)?"$/u.test(position))
    throw unsupportedOperation('Philips TIFF requires aligned pyramid levels')
  return {
    level: integer(node, 'PIIM_PIXEL_DATA_REPRESENTATION_NUMBER'),
    width: integer(node, 'PIIM_PIXEL_DATA_REPRESENTATION_COLUMNS'),
    height: integer(node, 'PIIM_PIXEL_DATA_REPRESENTATION_ROWS'),
    spacing: spacing(node),
  }
}

const parseSlide = (xml: string) => {
  const root = parseXmlDocument(xml)
  if (!philipsRoot(root)) throw invalidInput('Philips TIFF requires DPUfsImport XML')
  const images = new Map<string, XmlElement>()
  for (const image of objects(root, 'PIM_DP_SCANNED_IMAGES', 'DPScannedImage')) {
    const type = attribute(image, 'PIM_DP_IMAGE_TYPE')?.text.trim()
    if (!type || images.has(type)) throw invalidInput('Missing or duplicate Philips image type')
    if (type !== 'WSI' && type !== 'LABELIMAGE' && type !== 'MACROIMAGE')
      throw unsupportedOperation(`Unsupported Philips image type ${type.slice(0, 32)}`)
    images.set(type, image)
  }
  const wsi = images.get('WSI')
  if (!wsi) throw invalidInput('Missing Philips WSI')
  const representations = objects(
    wsi,
    'PIIM_PIXEL_DATA_REPRESENTATION_SEQUENCE',
    'PixelDataRepresentation',
  )
    .map(representation)
    .sort((a, b) => a.level - b.level)
  if (representations.some(({ level }, index) => level !== index))
    throw invalidInput('Philips levels must be unique and consecutive from zero')
  const base = representations[0]
  if (
    (attribute(wsi, 'PIM_DP_IMAGE_COLUMNS') &&
      integer(wsi, 'PIM_DP_IMAGE_COLUMNS') !== base?.width) ||
    (attribute(wsi, 'PIM_DP_IMAGE_ROWS') && integer(wsi, 'PIM_DP_IMAGE_ROWS') !== base?.height)
  )
    throw invalidInput('Philips WSI dimensions disagree with level zero')
  return { images, representations, spacing: spacing(wsi) }
}

const validateDirectory = async (
  directory: TiffDirectory,
  context: Readonly<ScientificOpenContext>,
) => {
  const { compression, photometric } = directory
  if (
    directory.planar ||
    directory.samplesPerPixel !== 3 ||
    directory.bitsPerSample.some((bits) => bits !== 8) ||
    directory.sampleFormats.some((format) => format !== 1) ||
    ![1, 5, 7, 8, 32946, 32773].includes(compression) ||
    (photometric !== 2 && !(photometric === 6 && compression === 7))
  )
    throw unsupportedOperation('Philips TIFF requires chunky 8-bit RGB or YCbCr JPEG images')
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
    throw unsupportedOperation('Philips TIFF requires top-left orientation')
}

const pyramidLevels = (
  representations: readonly ReturnType<typeof representation>[],
  directories: readonly TiffDirectory[],
) => {
  const base = representations[0]
  if (!base || representations.length !== directories.length)
    throw invalidInput('Philips pixel representations must match tiled TIFF levels')
  // Physical TIFF dimensions include different amounts of right/bottom
  // padding at each level. Use the spacing ratio, allowing decimal rounding
  // in the XML, instead of dividing padded dimensions.
  let previous = 0
  return representations.map(({ level, width: paddedWidth, height: paddedHeight, spacing }) => {
    const directory = directories[level]
    if (!directory || paddedWidth !== directory.width || paddedHeight !== directory.height)
      throw invalidInput(`Philips level ${level} dimensions disagree with the TIFF directory`)
    const { tileWidth, tileHeight } = directory
    if (!tileWidth || !tileHeight || tileWidth > 4096 || tileHeight > 4096)
      throw unsupportedOperation('Philips TIFF requires tiles up to 4096 pixels per side')
    const dx = spacing.x / base.spacing.x
    const dy = spacing.y / base.spacing.y
    const downsample = Math.round(dx)
    if (
      !Number.isSafeInteger(downsample) ||
      downsample <= previous ||
      Math.abs(dx - downsample) > downsample * 1e-4 ||
      Math.abs(dy - downsample) > downsample * 1e-4
    )
      throw unsupportedOperation('Philips TIFF requires increasing, integral level spacing ratios')
    previous = downsample
    const width = Math.floor(base.width / downsample)
    const height = Math.floor(base.height / downsample)
    if (
      !width ||
      !height ||
      paddedWidth < width ||
      paddedHeight < height ||
      paddedWidth - width >= tileWidth ||
      paddedHeight - height >= tileHeight
    )
      throw invalidInput('Philips TIFF padding disagrees with level spacing')
    return { directory, downsample, width, height, tileWidth, tileHeight }
  })
}

export type PhilipsLevel = ReturnType<typeof pyramidLevels>[number]

export type PhilipsAssociatedImage =
  | { readonly kind: 'directory'; readonly image: TiffDirectory }
  | { readonly kind: 'xml'; readonly image: BaselineJpeg }

const embeddedJpeg = (encoded: string): BaselineJpeg => {
  let text: string
  try {
    text = atob(encoded)
  } catch {
    throw invalidInput('Invalid Philips Base64 image data')
  }
  const bytes = new Uint8Array(text.length)
  for (let i = 0; i < bytes.length; i++) bytes[i] = text.charCodeAt(i)
  const jpeg = parseBaselineJpeg(bytes, false)
  if (jpeg?.components.length !== 3)
    throw unsupportedOperation('Philips XML images require three-component baseline JPEG')
  return jpeg
}

export const readPhilipsSlide = async (
  document: TiffDocument,
  context: Readonly<ScientificOpenContext>,
) => {
  const first = document.topLevelDirectories[0]
  if (!first?.tiled) throw invalidInput('Philips TIFF requires a tiled first directory')
  const signal = context.signal === undefined ? {} : { signal: context.signal }
  const software = await first.getTag(305, { maxBytes: 4096, ...signal })
  if (software?.kind !== 'ascii' || !software.value.startsWith('Philips'))
    throw invalidInput('Missing Philips TIFF Software signature')
  const description = await first.getTag(270, { maxBytes: descriptionLimit, ...signal })
  if (description?.kind !== 'ascii') throw invalidInput('Missing Philips TIFF ImageDescription XML')
  const { images, representations, spacing } = parseSlide(description.value)
  const tiled: TiffDirectory[] = []
  const associated = new Map<string, PhilipsAssociatedImage>()
  for (const directory of document.topLevelDirectories) {
    throwIfAborted(context.signal)
    await validateDirectory(directory, context)
    const tag =
      directory === first ? undefined : await directory.getTag(270, { maxBytes: 65536, ...signal })
    const name = tag?.kind === 'ascii' ? tag.value.trim() : ''
    if (directory.tiled) {
      if (directory !== first) {
        const level = name.match(/^level=(\d+)(?:\s|$)/iu)?.[1]
        if (name && (level === undefined || Number(level) !== tiled.length))
          throw invalidInput('Philips TIFF level label disagrees with the directory sequence')
      }
      tiled.push(directory)
    } else {
      const id = name.match(/^(Macro|Label)/iu)?.[1]?.toLowerCase()
      if (!id) throw unsupportedOperation('Unrecognized Philips TIFF associated image')
      if (associated.has(id)) throw invalidInput(`Duplicate Philips TIFF ${id}`)
      associated.set(id, { kind: 'directory', image: directory })
    }
  }
  const levels = pyramidLevels(representations, tiled)
  for (const id of ['macro', 'label']) {
    // Directory copies take precedence. Publicly redacted XML may retain
    // the image type while omitting the payload entirely.
    const image = images.get(id === 'macro' ? 'MACROIMAGE' : 'LABELIMAGE')
    if (image && !associated.has(id)) {
      const encoded = attribute(image, 'PIM_DP_IMAGE_DATA')?.text.trim()
      if (encoded) associated.set(id, { kind: 'xml', image: embeddedJpeg(encoded) })
    }
    const source = associated.get(id)?.image
    if (source && source.width * source.height > philipsRegionPixels)
      throw limitExceeded('Philips associated image exceeds 16777216 pixels')
  }
  return { levels, spacing, associated, software: software.value }
}
