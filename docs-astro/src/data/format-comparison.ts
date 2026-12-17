// Format support in other libraries, for the home page comparison table.
// The PureJsImage column comes from format-overview.json. Recheck the sources
// below before changing a cell, then update `comparisonChecked`.

export type SupportTone = 'yes' | 'partial' | 'no'

export interface SupportCell {
  readonly tone: SupportTone
  readonly label: string
}

export interface OtherLibrarySupport {
  readonly sharp: SupportCell
  readonly jimp: SupportCell
  readonly canvas: SupportCell
}

export const comparisonChecked = '2026-12-16'

export const comparisonSources = [
  { label: 'Sharp installation', url: 'https://sharp.pixelplumbing.com/install' },
  { label: 'Sharp output options', url: 'https://sharp.pixelplumbing.com/api-output' },
  { label: 'Jimp 2.3 documentation', url: 'https://jimp-dev.github.io/jimp/' },
  { label: 'Jimp WASM plugins', url: 'https://jimp-dev.github.io/jimp/guides/webp/' },
  {
    label: 'MDN image file types',
    url: 'https://developer.mozilla.org/en-US/docs/Web/Media/Guides/Formats/Image_types',
  },
  {
    label: 'MDN canvas toBlob',
    url: 'https://developer.mozilla.org/en-US/docs/Web/API/HTMLCanvasElement/toBlob',
  },
  {
    label: 'Can I use: canvas WebP output',
    url: 'https://caniuse.com/mdn-api_htmlcanvaselement_toblob_type_parameter_webp',
  },
  { label: 'Can I use: HEIF', url: 'https://caniuse.com/heif' },
  { label: 'Can I use: JPEG 2000', url: 'https://caniuse.com/jpeg2000' },
] as const

const readWrite: SupportCell = { tone: 'yes', label: 'Read and write' }
const readOnly: SupportCell = { tone: 'partial', label: 'Read only' }
const safariOnly: SupportCell = { tone: 'partial', label: 'Read in Safari only' }
const customBuild: SupportCell = { tone: 'partial', label: 'Custom libvips build' }
const plugin: SupportCell = { tone: 'partial', label: 'WASM plugin' }
const none: SupportCell = { tone: 'no', label: 'No' }

// Keyed by codec ID from capabilities/manifest.json.
export const otherLibrarySupport: Readonly<Record<string, OtherLibrarySupport>> = {
  jpeg: {
    sharp: readWrite,
    jimp: readWrite,
    canvas: { tone: 'partial', label: 'Read. Write in most browsers' },
  },
  png: { sharp: readWrite, jimp: readWrite, canvas: readWrite },
  webp: {
    sharp: readWrite,
    jimp: plugin,
    canvas: { tone: 'partial', label: 'Read. No write in Safari' },
  },
  avif: { sharp: readWrite, jimp: plugin, canvas: readOnly },
  jpegxl: {
    sharp: customBuild,
    jimp: plugin,
    canvas: { tone: 'partial', label: 'Read in some browsers' },
  },
  gif: { sharp: readWrite, jimp: readWrite, canvas: readOnly },
  bmp: { sharp: none, jimp: readWrite, canvas: readOnly },
  tiff: { sharp: readWrite, jimp: readWrite, canvas: safariOnly },
  ico: { sharp: none, jimp: readWrite, canvas: readOnly },
  jpeg2000: { sharp: customBuild, jimp: plugin, canvas: none },
  hdr: { sharp: none, jimp: none, canvas: none },
  qoi: { sharp: none, jimp: none, canvas: none },
  netpbm: { sharp: none, jimp: none, canvas: none },
  tga: { sharp: none, jimp: none, canvas: none },
  heif: { sharp: customBuild, jimp: none, canvas: safariOnly },
}

export const nativeBinaries = {
  purejsimage: { tone: 'yes', label: 'None' },
  sharp: { tone: 'partial', label: 'Required. Prebuilt for each platform' },
  jimp: { tone: 'yes', label: 'None' },
  canvas: { tone: 'partial', label: 'Built into the browser' },
} as const satisfies Readonly<Record<string, SupportCell>>
