import { throwIfAborted } from '../../abort.ts'
import { invalidInput, limitExceeded, unsupportedOperation } from '../../errors.ts'
import type { TiffDirectory, TiffDocument } from '../../tiff/types.ts'
import { parseXmlDocument, type XmlElement, xmlChildren } from '../../xml.ts'
import type { ScientificOpenContext } from '../reader.ts'
import { probeTiffTags } from './slide-tiff-probe.ts'

const invalid = (message: string) => invalidInput(`Ventana BIF ${message}`)
const unsupported = (message: string) => unsupportedOperation(`Ventana BIF ${message}`)
const one = (node: XmlElement, name: string) => {
  const elements = xmlChildren(node, name)
  if (elements.length !== 1 || !elements[0]) throw invalid(`expected one ${name}`)
  return elements[0]
}
const integer = (node: XmlElement, key: string, min = 0) => {
  const value = Number(node.attributes[key])
  if (!/^\d+$/u.test(node.attributes[key] ?? '') || !Number.isSafeInteger(value) || value < min)
    throw invalid(`invalid ${node.name}.${key}`)
  return value
}
const scan = (root: XmlElement) =>
  root.name === 'iScan' ? root : root.name === 'Metadata' ? one(root, 'iScan') : undefined
const xml = (text: string) =>
  parseXmlDocument(text.endsWith('\0') ? text.slice(0, -1) : text, { maxElements: 32768 })

export const hasVentanaSignature = async (context: Readonly<ScientificOpenContext>) => {
  const text = await probeTiffTags(context, {
    textTag: 700,
    requireBigTiff: true,
    maxDescriptionBytes: 4096,
    descriptionLimit: 4096,
    requireTiles: false,
  })
  if (!text) return false
  try {
    const scanner = scan(xml(text))
    return !!scanner?.attributes.Magnification && !!scanner.attributes.ScanRes
  } catch {
    return false
  }
}

const xmp = async (
  directory: TiffDirectory,
  context: Readonly<ScientificOpenContext>,
  limit: number,
) => {
  const tag = directory.getTagInfo?.(700)
  if (tag?.fieldType !== 1) throw invalid('missing XMP bytes')
  if (tag.byteLength > limit) throw limitExceeded('Ventana XMP exceeds the metadata limit')
  const data = await directory.getTag(700, { ...context, maxBytes: limit })
  if (data?.kind !== 'numbers') throw invalid('invalid XMP tag')
  return xml(new TextDecoder().decode(Uint8Array.from(data.values)))
}

const placement = (root: XmlElement, base: TiffDirectory) => {
  if (root.name !== 'EncodeInfo' || root.attributes.Ver !== '2')
    throw unsupported('requires EncodeInfo version 2')
  const area = one(root, 'AoiOrigin')
  const origin = one(area, 'AOI0')
  const stitch = one(root, 'SlideStitchInfo')
  if (
    area.children.length !== 1 ||
    integer(origin, 'OriginX') ||
    integer(origin, 'OriginY') ||
    stitch.children.length !== 2 ||
    xmlChildren(stitch, 'ImageInfo').length !== 1
  )
    throw unsupported('requires one area at the TIFF origin')
  const image = one(stitch, 'ImageInfo')
  const frames = one(stitch, 'FrameInfo')
  for (const info of [image, frames])
    if (info.attributes.AOIScanned !== '1' || info.attributes.AOIIndex !== '0')
      throw unsupported('requires a single scanned area')
  const cols = integer(image, 'NumCols', 1)
  const rows = integer(image, 'NumRows', 1)
  const width = integer(image, 'Width', 1)
  const height = integer(image, 'Height', 1)
  if (cols * rows > 16384) throw limitExceeded('Ventana frame grid exceeds 16,384 frames')
  const declared = one(one(root, 'SlideInfo'), 'AoiInfo')
  if (
    integer(declared, 'XIMAGESIZE') !== width ||
    integer(declared, 'YIMAGESIZE') !== height ||
    integer(declared, 'NumRows') !== rows ||
    integer(declared, 'NumCols') !== cols ||
    declared.attributes['Pos-X'] !== image.attributes['Pos-X'] ||
    declared.attributes['Pos-Y'] !== image.attributes['Pos-Y'] ||
    width !== base.tileWidth ||
    height !== base.tileHeight ||
    rows * height !== base.height ||
    (base.width !== cols * width && base.width !== (cols + 1) * width)
  )
    throw invalid('area, frame grid and TIFF dimensions disagree')
  const present = new Set<number>()
  for (const frame of xmlChildren(frames, 'Frame')) {
    const point = /^(\d+),(\d+)$/u.exec(frame.attributes.XY ?? '')
    const x = Number(point?.[1]),
      y = Number(point?.[2])
    if (!point || x >= cols || y >= rows || frame.attributes.Z !== '0' || present.has(y * cols + x))
      throw invalid('invalid or duplicate frame coordinates')
    present.add(y * cols + x)
  }
  if (present.size !== cols * rows) throw invalid('incomplete frame grid')

  // TileJointInfo numbers frames from one in serpentine acquisition
  // order. Decode both endpoints before attributing a shift to a column.
  const position = (id: number) => {
    if (id > cols * rows) throw invalid('joint refers to a nonexistent frame')
    const row = Math.floor((id - 1) / cols)
    const x = (id - 1) % cols
    return { row, col: row % 2 ? cols - 1 - x : x }
  }
  const overlap: number[] = []
  const edges = new Set<number>()
  for (const joint of xmlChildren(image, 'TileJointInfo')) {
    const a = position(integer(joint, 'Tile1', 1))
    const b = position(integer(joint, 'Tile2', 1))
    const { Direction: direction, FlagJoined, Confidence } = joint.attributes
    if (FlagJoined !== '1' || Confidence !== '100' || integer(joint, 'OverlapY') !== 0)
      throw unsupported('requires fully joined frames without vertical shifts')
    const horizontal = direction === 'LEFT'
    const shift = integer(joint, 'OverlapX')
    if (horizontal) {
      if (b.row !== a.row || b.col !== a.col + 1) throw invalid('nonadjacent horizontal joint')
      if (shift * 2 >= width || (overlap[a.col] !== undefined && overlap[a.col] !== shift))
        throw unsupported('requires consistent horizontal overlaps below half a frame')
      overlap[a.col] = shift
    } else if (direction !== 'UP' || b.row !== a.row + 1 || b.col !== a.col || shift)
      throw unsupported('requires LEFT and unshifted UP joints')
    const key = (a.row * cols + a.col) * 2 + Number(horizontal)
    if (edges.has(key)) throw invalid('duplicate joint')
    edges.add(key)
  }
  if (edges.size !== (cols - 1) * rows + (rows - 1) * cols) throw invalid('incomplete joint grid')
  return { columns: cols, rows, frameWidth: width, frameHeight: height, overlap }
}

// Split each repeated strip of pixels at its midpoint. Round cumulative
// offsets at each resolution so small fractional overlaps do not drift.
const levelLayout = (
  grid: ReturnType<typeof placement>,
  directory: TiffDirectory,
  scale: number,
) => {
  const { columns, frameWidth, overlap } = grid
  if (frameWidth % scale !== 0) throw unsupported('nonintegral frame width at reduced level')
  let start = 0,
    removed = 0,
    offset = 0
  const spans = []
  for (const [column, shared] of overlap.entries()) {
    const next = Math.round((removed + shared) / scale)
    const end = Math.round(((column + 1) * frameWidth - removed - shared / 2) / scale)
    removed += shared
    if (next === offset) continue
    if (end <= start) throw invalid('collapsed horizontal seam')
    spans.push({ start, end, offset })
    start = end
    offset = next
  }
  const width = (columns * frameWidth) / scale - offset
  if (width <= start || width + offset > directory.width) throw invalid('invalid stitched width')
  spans.push({ start, end: width, offset })
  return { directory, scale, width, height: directory.height, spans }
}

export const readVentana = async (doc: TiffDocument, context: Readonly<ScientificOpenContext>) => {
  const first = doc.topLevelDirectories[0]
  if (!doc.bigTiff || !first) throw unsupported('requires BigTIFF')
  const head = await xmp(first, context, 4096)
  const scanner = scan(head)
  const model = scanner?.attributes.ScannerModel
  if (
    !scanner ||
    model !== 'VENTANA DP 200' ||
    scanner.attributes.Mode !== 'brightfield' ||
    scanner.attributes['Z-layers'] !== '1'
  )
    throw unsupported('requires a single-plane DP 200 brightfield slide')
  const magnification = Number(scanner.attributes.Magnification)
  const spacing = Number(scanner.attributes.ScanRes)
  if (!(spacing > 0 && magnification > 0) || !Number.isFinite(spacing * magnification))
    throw invalid('invalid scan calibration')
  const registered = xmlChildren(head, 'ProcessingParameters').flatMap((item) =>
    xmlChildren(item, 'Registration'),
  )
  if (registered.some((item) => item.attributes.Method !== 'None'))
    throw unsupported('unsupported registration method')
  const associated = []
  const images = new Map<number, { directory: TiffDirectory; mag: number }>()
  for (const directory of doc.topLevelDirectories) {
    throwIfAborted(context.signal)
    const label = await directory.getTag(270, { ...context, maxBytes: 512 })
    if (label?.kind !== 'ascii') throw invalid('missing TIFF description')
    const name = label.value.trim()
    const match = /^level=(\d+) mag=(\d+(?:\.\d+)?) quality=\d+$/u.exec(name)
    const gray = name === 'Probability_Image'
    const orientation = await directory.getTag(274, context)
    if (
      directory.planar ||
      directory.subIfds.length ||
      directory.bitsPerSample.some((n) => n !== 8) ||
      directory.sampleFormats.some((n) => n !== 1) ||
      ![1, 5, 7].includes(directory.compression) ||
      (orientation && (orientation.kind !== 'numbers' || orientation.values[0] !== 1)) ||
      (gray
        ? directory.samplesPerPixel !== 1 || directory.photometric !== 1
        : directory.samplesPerPixel !== 3 ||
          (directory.photometric !== 2 &&
            !(directory.photometric === 6 && directory.compression === 7)))
    )
      throw unsupported('requires top-left unsigned 8-bit chunky images')
    if (match) {
      const index = Number(match[1])
      if (!directory.tiled || images.has(index)) throw invalid('invalid or duplicate pyramid level')
      images.set(index, { directory, mag: Number(match[2]) })
    } else {
      const id = gray
        ? 'probability'
        : name === 'Thumbnail'
          ? 'thumbnail'
          : /^Label[ _]Image$/u.test(name)
            ? 'macro'
            : undefined
      if (!id) throw unsupported('unrecognized associated image')
      associated.push({ id, directory, name })
    }
  }
  const base = images.get(0)?.directory
  if (!base) throw invalid('missing level zero')
  const encoded = await xmp(base, context, 1048576)
  const scanInfo = one(one(encoded, 'SlideInfo'), 'iScan')
  if (
    scanInfo.attributes.ScannerModel !== model ||
    scanInfo.attributes.Mode !== scanner.attributes.Mode ||
    one(scanInfo, 'AOI0').attributes.AOIScanned !== '1' ||
    Number(scanInfo.attributes.ScanRes) !== spacing ||
    Number(scanInfo.attributes.Magnification) !== magnification ||
    scanInfo.attributes['Z-layers'] !== '1'
  )
    throw invalid('conflicting scanner metadata')
  const grid = placement(encoded, base)
  const levels = Array.from({ length: images.size }, (_, i) => {
    const level = images.get(i),
      scale = 2 ** i
    if (
      !level ||
      level.mag * scale !== magnification ||
      level.directory.width * scale !== base.width ||
      level.directory.height * scale !== base.height
    )
      throw invalid('non-dyadic or incomplete pyramid')
    return levelLayout(grid, level.directory, scale)
  })
  return {
    levels,
    associated,
    metadata: { model, spacing, magnification, ...grid, seam: 'overlap midpoint' },
  }
}
