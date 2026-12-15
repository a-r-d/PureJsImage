type RegisteredFormat =
  | 'avif'
  | 'bmp'
  | 'gif'
  | 'hdr'
  | 'heif'
  | 'ico'
  | 'jp2'
  | 'jpeg'
  | 'netpbm'
  | 'png'
  | 'qoi'
  | 'tga'
  | 'tiff'
  | 'webp'

export interface RecognizedInputFormat {
  readonly name: string
  readonly registeredFormat?: RegisteredFormat
  readonly malformedMessage?: string
}

type SignatureEntry = readonly [
  name: string,
  registered: RegisteredFormat | undefined,
  signatures: readonly (readonly number[])[],
]
const magicFormats: readonly SignatureEntry[] = [
  ['PNG', 'png', [[137, 80, 78, 71, 13, 10, 26, 10]]],
  ['JPEG', 'jpeg', [[0xff, 0xd8, 0xff]]],
  [
    'GIF',
    'gif',
    [
      [71, 73, 70, 56, 55, 97],
      [71, 73, 70, 56, 57, 97],
    ],
  ],
  ['BMP', 'bmp', [[66, 77]]],
  [
    'Radiance HDR',
    'hdr',
    [
      [0x23, 0x3f, 0x52, 0x41, 0x44, 0x49, 0x41, 0x4e, 0x43, 0x45],
      [0x23, 0x3f, 0x52, 0x47, 0x42, 0x45],
    ],
  ],
  ['QOI', 'qoi', [[0x71, 0x6f, 0x69, 0x66]]],
  [
    'Netpbm',
    'netpbm',
    [
      [0x50, 0x31],
      [0x50, 0x32],
      [0x50, 0x33],
      [0x50, 0x34],
      [0x50, 0x35],
      [0x50, 0x36],
      [0x50, 0x37],
      [0x50, 0x46],
      [0x50, 0x66],
    ],
  ],
  [
    'TIFF',
    'tiff',
    [
      [73, 73, 42, 0],
      [77, 77, 0, 42],
    ],
  ],
  [
    'BigTIFF',
    undefined,
    [
      [73, 73, 43, 0, 8, 0, 0, 0],
      [77, 77, 0, 43, 0, 8, 0, 0],
    ],
  ],
  ['PDF', undefined, [[37, 80, 68, 70, 45]]],
  ['ICO', 'ico', [[0, 0, 1, 0]]],
  ['CUR', undefined, [[0, 0, 2, 0]]],
  ['JPEG XL codestream', undefined, [[0xff, 0x0a]]],
  ['JPEG XL container', undefined, [[0, 0, 0, 12, 74, 88, 76, 32, 13, 10, 135, 10]]],
  ['JPEG 2000 container', 'jp2', [[0, 0, 0, 12, 106, 80, 32, 32, 13, 10, 135, 10]]],
  ['JPEG 2000 codestream', undefined, [[0xff, 0x4f, 0xff, 0x51]]],
  ['WebP', 'webp', [[82, 73, 70, 70]]],
]

const startsWith = (data: Uint8Array, signature: readonly number[], offset = 0): boolean => {
  if (offset < 0 || offset + signature.length > data.byteLength) return false
  for (let index = 0; index < signature.length; index += 1) {
    if (data[offset + index] !== signature[index]) return false
  }
  return true
}

const svgFormat = (data: Uint8Array): RecognizedInputFormat | undefined => {
  // TextDecoder consumes a leading UTF-8 BOM. Skip XML whitespace in the
  // decoded string throughout, including between comments and declarations.
  const text = new TextDecoder().decode(data).toLowerCase()
  let element = 0
  const skipWhitespace = (): void => {
    while (element < text.length && ' \t\r\n'.includes(text.charAt(element))) element++
  }
  skipWhitespace()
  while (element < text.length) {
    if (text.startsWith('<?', element)) {
      const end = text.indexOf('?>', element + 2)
      if (end < 0) return undefined
      element = end + 2
      skipWhitespace()
      continue
    }
    if (text.startsWith('<!--', element)) {
      const end = text.indexOf('-->', element + 4)
      if (end < 0) return undefined
      element = end + 3
      skipWhitespace()
      continue
    }
    if (text.startsWith('<!doctype', element)) {
      let end = element + 9
      let quote: '"' | "'" | undefined
      let subsetDepth = 0
      for (; end < text.length; end += 1) {
        const character = text[end]
        if (quote) {
          if (character === quote) quote = undefined
        } else if (character === '"' || character === "'") quote = character
        else if (character === '[') subsetDepth += 1
        else if (character === ']') subsetDepth = Math.max(0, subsetDepth - 1)
        else if (character === '>' && subsetDepth === 0) break
      }
      if (end >= text.length) return undefined
      element = end + 1
      skipWhitespace()
      continue
    }
    break
  }
  if (!text.startsWith('<svg', element)) return undefined
  const terminator = text[element + 4]
  return terminator !== undefined && '>/ \t\r\n'.includes(terminator) ? { name: 'SVG' } : undefined
}

// The detection probe and the diagnostic reader use the same 32/64-bit box header.
function ftyp(data: Uint8Array, sourceSize: number) {
  if (data.length < 8 || !startsWith(data, [102, 116, 121, 112], 4)) return
  const view = new DataView(data.buffer, data.byteOffset, data.length)
  const size = view.getUint32(0)
  if (size !== 1) return { contentOffset: 8, declaredSize: size || sourceSize }
  if (data.length >= 16) return { contentOffset: 16, declaredSize: Number(view.getBigUint64(8)) }
}

export function ftypProbeLength(data: Uint8Array, sourceSize: number) {
  const size = ftyp(data, sourceSize)?.declaredSize
  return size && size >= 16 ? Math.min(sourceSize, size, 65536) : data.length
}

const fourCharacters = (data: Uint8Array, offset: number) =>
  String.fromCharCode(
    Number(data[offset]),
    Number(data[offset + 1]),
    Number(data[offset + 2]),
    Number(data[offset + 3]),
  )

const isobmffBrands = (data: Uint8Array): readonly string[] => {
  const box = ftyp(data, data.length)
  if (!box || !Number.isSafeInteger(box.declaredSize) || data.length < box.contentOffset + 8)
    return []
  const { contentOffset, declaredSize } = box
  const end = Math.min(data.byteLength, declaredSize)
  if (declaredSize < contentOffset + 8 || (end - contentOffset) % 4 !== 0) return []
  const brands = [fourCharacters(data, contentOffset)]
  for (let offset = contentOffset + 8; offset + 4 <= end; offset += 4) {
    brands.push(fourCharacters(data, offset))
  }
  return brands
}

const isobmffFormat = (data: Uint8Array): RecognizedInputFormat | undefined => {
  const brands = isobmffBrands(data)
  if (brands.some((brand) => brand === 'avif' || brand === 'avis')) {
    return { name: 'AVIF', registeredFormat: 'avif' }
  }
  const heifBrands = new Set([
    'heic',
    'heix',
    'hevc',
    'hevx',
    'heim',
    'heis',
    'hevm',
    'hevs',
    'mif1',
    'mif3',
    'miaf',
    'msf1',
  ])
  return brands.some((brand) => heifBrands.has(brand))
    ? { name: 'HEIF/HEIC', registeredFormat: 'heif' }
    : undefined
}

const prefixedJpeg = (data: Uint8Array): RecognizedInputFormat | undefined => {
  const maximumOffset = Math.min(16, data.byteLength - 3)
  for (let offset = 1; offset <= maximumOffset; offset += 1) {
    if (!startsWith(data, [0xff, 0xd8, 0xff], offset)) continue
    return {
      name: 'JPEG',
      registeredFormat: 'jpeg',
      malformedMessage: `JPEG SOI marker starts at byte ${offset}; leading data is invalid`,
    }
  }
  return undefined
}

const tgaFormat = (data: Uint8Array): RecognizedInputFormat | undefined => {
  if (data.byteLength < 18) return undefined
  const colorMapType = data[1] ?? 0
  const imageType = data[2] ?? 0
  const colorMapDepth = data[7] ?? 0
  const width = (data[12] ?? 0) | ((data[13] ?? 0) << 8)
  const height = (data[14] ?? 0) | ((data[15] ?? 0) << 8)
  const pixelDepth = data[16] ?? 0
  const knownType = [1, 2, 3, 9, 10, 11].includes(imageType)
  const rgbDepth = (n: number) => [15, 16, 24, 32].includes(n)
  const validDepth =
    imageType === 2 || imageType === 10
      ? rgbDepth(pixelDepth)
      : pixelDepth === 8 || pixelDepth === 16
  const validMap = colorMapType === 0 || (colorMapType === 1 && rgbDepth(colorMapDepth))
  return knownType && validDepth && validMap && width > 0 && height > 0
    ? { name: 'TGA', registeredFormat: 'tga' }
    : undefined
}

export const recognizeInputFormat = (data: Uint8Array): RecognizedInputFormat | undefined => {
  for (const [name, registeredFormat, signatures] of magicFormats) {
    if (!signatures.some((signature) => startsWith(data, signature))) continue
    if (name === 'WebP' && !startsWith(data, [87, 69, 66, 80], 8)) continue
    return registeredFormat ? { name, registeredFormat } : { name }
  }
  return isobmffFormat(data) ?? prefixedJpeg(data) ?? tgaFormat(data) ?? svgFormat(data)
}
