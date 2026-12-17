import type { Method, Parameter } from './types.ts'

const executionOptions: readonly Parameter[] = [
  {
    name: 'options.signal',
    type: 'AbortSignal',
    description: 'Cancel this output operation, including reads from its source.',
  },
  {
    name: 'options.evidence',
    type: 'EvidenceContext',
    description: 'Pass a session context from `purejsimage/evidence` to record the work.',
  },
]

const jpegLibrary = `import { createImageLibrary } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])`

const browserPhoto = `import { createImageLibrary } from 'purejsimage/browser'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const response = await fetch('/photo.jpg')
if (!response.ok) throw new Error(response.statusText)
const photo = await images.open(await response.blob(), {
  limits: { maxInputBytes: 12_000_000, maxPixels: 24_000_000 },
})`

export const io: readonly Method[] = [
  {
    id: 'formats',
    name: 'formats',
    signature: 'formats(): readonly string[]',
    summary:
      'Check which image formats you registered before opening a file or choosing an encoder.',
    parameters: [],
    returns: 'A new array of format names in registration order.',
    example: `import { createImageLibrary } from 'purejsimage'
import { allWebCodecs } from 'purejsimage/codecs/web'

const images = createImageLibrary(allWebCodecs)
console.log(images.formats().join(', '))`,
    expected: 'Prints `jpeg, png, webp, avif`.',
    pitfall:
      'A registered codec can be read-only. Check output support before choosing a format for `encode()`.',
    memory: 'Only allocates the list of names. It reads no files.',
    related: ['open', 'encode'],
    source: 'src/codec.ts',
    runtime: 'Node.js',
    guide: { href: '/guides/#library', label: 'Register codecs for input and output' },
  },
  {
    id: 'open',
    name: 'open',
    signature: 'open(input: ImageInput, options?: ImageOpenOptions): Promise<Image>',
    summary:
      'Open an encoded image from a file, byte array or custom source. The library detects the format from the contents.',
    parameters: [
      {
        name: 'input',
        type: 'ImageInput',
        description:
          'A File, Blob, Uint8Array, ArrayBuffer or ImageSource. Node.js also accepts a Buffer or local path.',
      },
      {
        name: 'options.limits',
        type: 'ImageLimitOptions',
        description:
          'Limit compressed bytes, dimensions, pixels, frames and decoded bytes. Override only the limits you need.',
      },
      {
        name: 'options.frame',
        type: 'number',
        description:
          'Choose one frame or TIFF page, starting at zero. For an animation, this gives the displayed frame with earlier changes applied.',
      },
      {
        name: 'options.animated',
        type: 'boolean',
        default: 'false',
        description:
          'Process a supported GIF, WebP, APNG or AVIF animation, or a supported HEIC sequence with the experimental codec. Omit `frame` when this is true.',
      },
      {
        name: 'options.resolutionLevel',
        type: 'number',
        description:
          'Select a stored resolution. Use 0 for the main image. Higher levels select smaller TIFF images or linked HEIC previews.',
      },
      {
        name: 'options.tolerantDecoding',
        type: 'boolean',
        default: 'true',
        description:
          'Set to false to require the exact restart marker sequence in a baseline JPEG.',
      },
      {
        name: 'options.alphaChannel',
        type: 'number',
        description:
          'If a JPEG XL file has multiple alpha channels, select one by its zero-based index.',
      },
      {
        name: 'options.alphaOutput',
        type: "'preserve' | 'straight'",
        description:
          'Choose `straight` to unpremultiply JPEG XL colors. Fully transparent pixels then have zero color.',
      },
      {
        name: 'options.hdrOutput',
        type: "'encoded' | 'linear-float' | 'tone-map-srgb'",
        description:
          'For supported JPEG XL images with PQ or HLG, choose linear floating-point samples or tone-map to sRGB for a standard display.',
      },
      {
        name: 'options.colorOutput',
        type: "'preserve' | 'srgb'",
        description:
          'Use `preserve` for 16-bit RGBA from 10-bit or 12-bit SDR AVIF stills and grids. For JPEG XL, preserve source colors or convert supported colors to sRGB. Omit `keepIcc()` when converting to sRGB.',
      },
      {
        name: 'options.threads',
        type: 'number',
        default: '1',
        description:
          'Maximum parallel jobs. Large AVIF grids in Node can use four jobs. Large JPEG XL stills can use up to three extra workers, with up to 128 MiB per extra lossless encoder worker plus its heap. Browsers need a same-origin module worker. The library falls back to one job when workers are unavailable.',
      },
      {
        name: 'options.signal',
        type: 'AbortSignal',
        description:
          'Cancel opening the source. Pass the signal to later calls too if they should stop.',
      },
    ],
    returns:
      'A promise for an Image. Call `metadata()` to inspect it or add transforms and choose an output.',
    example: `${jpegLibrary}
const photo = await images.open('photo.jpg', {
  limits: { maxInputBytes: 12_000_000, maxPixels: 24_000_000 },
})
const { format, width, height } = await photo.metadata()
console.log(format, width, height)`,
    expected: 'Prints `jpeg 1400 864` for the sample photo.',
    pitfall:
      'Opening a file checks its size and format. A later metadata or output call can still fail on a pixel limit or a damaged image.',
    memory:
      'A path or Blob lets the decoder read ranges. If you pass a byte array, keep it unchanged until all outputs finish. Limit upload size before buffering a request.',
    related: ['formats', 'metadata', 'from-raw', 'auto-orient'],
    source: 'src/image-core.ts',
    runtime: 'Node.js',
    guide: { href: '/guides/#open', label: 'Inspect an upload before resizing' },
  },
  {
    id: 'metadata',
    name: 'metadata',
    signature: 'metadata(options?: Readonly<AbortOptions>): Promise<ImageMetadata>',
    summary:
      'Read dimensions and format, or check what a crop or resize would produce before encoding.',
    parameters: [
      { name: 'options.signal', type: 'AbortSignal', description: 'Cancel the metadata read.' },
    ],
    returns:
      'An ImageMetadata object with width, height, format, MIME type and alpha information. Orientation, bit depth and frame count depend on the source.',
    example: `${jpegLibrary}
const photo = await images.open('photo.jpg')
const preview = photo.autoOrient().resize({
  width: 400, height: 400, fit: 'inside',
})
const original = await photo.metadata()
const planned = await preview.metadata()
console.log(original.width, original.height)
console.log(planned.width, planned.height)`,
    expected: 'Prints `1400 864` for the original and `400 247` for the preview.',
    pitfall:
      'After a transform, dimensions describe the planned result. Keep the original Image if you need both sizes.',
    memory: 'Reads metadata and calculates the new dimensions without creating the preview pixels.',
    related: ['open', 'auto-orient', 'resize'],
    source: 'src/image-core.ts',
    runtime: 'Node.js',
    guide: { href: '/guides/migrate-from-sharp/#preview', label: 'Check a resize before saving' },
  },
  {
    id: 'auto-orient',
    name: 'autoOrient',
    signature: 'autoOrient(): Image',
    summary:
      'Turn a photo upright, including mirrored orientations. JPEG, PNG, WebP and still AVIF can use XMP when EXIF has no orientation. Native AVIF transforms take priority.',
    parameters: [],
    returns:
      'A new Image with the orientation step added. Photos without an orientation tag keep their current orientation.',
    example: `${jpegLibrary}
const photo = await images.open('photo.jpg')
const upright = photo.autoOrient()
const { width, height } = await upright.metadata()
console.log(width, height)
await upright.resize({ width: 350 }).jpeg().toFile('upright.jpg')`,
    expected: 'The sample is already upright. It prints `1400 864` and writes a 350 × 216 JPEG.',
    pitfall:
      'Apply orientation before cropping to match the coordinates in an upright preview. Adding another rotation can turn the photo twice.',
    memory:
      'Quarter turns and some mirrored orientations reorder rows and can require extra storage. Check the upright dimensions with `metadata()` before encoding.',
    related: ['metadata', 'crop', 'resize', 'keep-exif'],
    source: 'src/image-core.ts',
    runtime: 'Node.js',
    guide: { href: '/blog/sideways-phone-photos/#resize', label: 'Fix a sideways phone photo' },
  },
  {
    id: 'keep-exif',
    name: 'keepExif',
    signature: 'keepExif(): Image',
    summary: 'Copy existing EXIF tags into a compatible output. The default is to remove them.',
    parameters: [],
    returns: 'A new Image that requests EXIF preservation when you encode it.',
    example: `import { createImageLibrary, defaultImageLimits, MemorySource } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
const bytes = await photo.autoOrient().resize({ width: 700 })
  .keepExif().jpeg().toBuffer()
const tags = await jpegCodec.preservedMetadata(
  new MemorySource(bytes), defaultImageLimits,
)
console.log(tags.exif?.byteLength ?? 0)`,
    expected:
      'Prints the number of EXIF bytes in the new JPEG. The sample has none, so it prints `0`. Try a camera JPEG with EXIF to see a positive count.',
    pitfall:
      'EXIF can include GPS coordinates. Omit this method on public copies if you need to remove location data. Applying `autoOrient()` resets a retained orientation tag to 1.',
    memory:
      'In 0.26.0, preserving JPEG metadata can read the entire compressed input. Budget for that read as well as the output bytes.',
    related: ['auto-orient', 'keep-icc', 'jpeg'],
    source: 'src/image-core.ts',
    runtime: 'Node.js',
    guide: { href: '/guides/#metadata', label: 'Keep EXIF and ICC together' },
  },
  {
    id: 'keep-icc',
    name: 'keepIcc',
    signature: 'keepIcc(): Image',
    summary: 'Keep an embedded ICC color profile when exporting to a format that can carry it.',
    parameters: [],
    returns:
      'A new Image that keeps tagged colors in their original color space and requests the matching profile on output.',
    example: `import { createImageLibrary, defaultImageLimits, MemorySource } from 'purejsimage'
import { jpegCodec } from 'purejsimage/codecs/jpeg'

const images = createImageLibrary([jpegCodec])
const photo = await images.open('photo.jpg')
const bytes = await photo.resize({ width: 700 }).keepIcc().jpeg().toBuffer()
const tags = await jpegCodec.preservedMetadata(
  new MemorySource(bytes), defaultImageLimits,
)
console.log(tags.icc?.byteLength ?? 0)`,
    expected:
      'Prints `0` for the untagged sample. With an embedded RGB profile, it prints the profile size in bytes.',
    pitfall:
      'The profile must match the output channels. An RGB profile cannot describe grayscale pixels. Use `keepExif()` separately for camera tags.',
    memory:
      'The encoder needs the profile bytes. In 0.26.0, reading JPEG metadata for preservation can also load the whole compressed input.',
    related: ['keep-exif', 'jpeg', 'png'],
    source: 'src/image-core.ts',
    runtime: 'Node.js',
    guide: { href: '/guides/#metadata', label: 'Keep a profile when resizing' },
  },
  {
    id: 'keep-xmp',
    name: 'keepXmp',
    signature: 'keepXmp(): Image',
    summary:
      'Copy one UTF-8 XMP packet unchanged from a still AVIF, JPEG XL or explicitly enabled HEIF image to AVIF or JPEG XL.',
    parameters: [],
    returns: 'A new Image that requests XMP preservation. A missing packet stays absent.',
    example: `import { createImageLibrary } from 'purejsimage'
import { avifCodec } from 'purejsimage/codecs/avif'
import { jpegxlCodec } from 'purejsimage/codecs/jpegxl'

const images = createImageLibrary([avifCodec, jpegxlCodec])
const source = images.fromRaw(Uint8Array.of(12, 34, 56), {
  width: 1, height: 1, format: 'rgb8',
})
const file = await source.avif({ lossless: 'rgb' }).toBuffer()
const image = await images.open(file)
await image.keepXmp().jpegxl().toFile('copy.jxl')`,
    expected:
      'Writes `copy.jxl` without XMP. Replace `file` with a still AVIF containing XMP to copy its packet.',
    pitfall:
      'XMP can contain private data. Omit this call for public copies. Combining it with `autoOrient()`, a flip or a rotation can leave stale orientation data and is unsupported.',
    memory:
      'The pipeline can copy up to 16 MiB. The separate `readXmp()` helper in `purejsimage/photo-metadata` reads up to 65,504 bytes from a still AVIF.',
    related: ['keep-exif', 'keep-icc', 'avif', 'jpegxl'],
    source: 'src/image-core.ts',
    runtime: 'Node.js',
  },
  {
    id: 'to-buffer',
    name: 'toBuffer',
    signature:
      'toBuffer(options?: ImageExecutionOptions): Promise<Uint8Array>\ntoBuffer(options: ImageExecutionOptions & { resolveWithObject: true }): Promise<{ data: Uint8Array, info: ImageOutputInfo }>',
    summary: 'Get the complete encoded file in memory. In Node.js the bytes are a Buffer.',
    parameters: [
      ...executionOptions,
      {
        name: 'options.resolveWithObject',
        type: 'boolean',
        default: 'false',
        description: 'Return the encoded bytes in data and the output details in info.',
      },
    ],
    returns:
      'A promise for the encoded bytes by default, or for `{ data, info }` with `resolveWithObject: true`.',
    example: `${jpegLibrary}
const photo = await images.open('photo.jpg')
const thumbnail = await photo.autoOrient()
  .resize({ width: 350, withoutEnlargement: true })
  .jpeg({ quality: 80 })
  .toBuffer()
console.log(Buffer.isBuffer(thumbnail), thumbnail.byteLength)`,
    expected: 'Prints `true 20537` with 0.26.0.',
    pitfall:
      'Choose an encoder such as `jpeg()` first. To work with individual pixels, call `toRaw()` before encoding.',
    memory:
      'The encoded chunks and the final buffer can coexist while the library joins them. Use `toSink()` if you can consume chunks as they arrive.',
    related: ['jpeg', 'to-uint8-array', 'to-raw', 'to-sink'],
    source: 'src/image-core.ts',
    runtime: 'Node.js',
    guide: { href: '/resize-image-nodejs/#buffer', label: 'Resize an uploaded Buffer' },
  },
  {
    id: 'to-uint8-array',
    name: 'toUint8Array',
    signature: 'toUint8Array(options?: Readonly<ImageExecutionOptions>): Promise<Uint8Array>',
    summary:
      'Get encoded file bytes for a web response or another JavaScript API in Node.js or a browser.',
    parameters: executionOptions,
    returns: 'A promise for a Uint8Array containing the complete encoded file.',
    example: `${browserPhoto}
const bytes = await photo.autoOrient().resize({ width: 350 })
  .jpeg({ quality: 80 }).toUint8Array()
const preview = new Response(bytes, { headers: { 'Content-Type': 'image/jpeg' } })
console.log(preview.headers.get('Content-Type'), bytes.byteLength)`,
    expected:
      'Prints `image/jpeg 20537` with 0.26.0. The second value is the preview size in bytes.',
    pitfall:
      'Set the response Content-Type to match the chosen encoder. The byte array alone has no MIME type.',
    memory:
      'Collects the full encoded file. Passing the bytes to another API can make an additional copy.',
    related: ['to-buffer', 'to-blob', 'to-sink', 'to-raw'],
    source: 'src/image-core.ts',
    runtime: 'Browser',
    guide: { href: '/guides/image-endpoints/#handler', label: 'Send an image in an HTTP response' },
  },
  {
    id: 'to-blob',
    name: 'toBlob',
    signature: 'toBlob(options?: Readonly<ImageExecutionOptions>): Promise<Blob>',
    summary: 'Create a Blob for a browser upload, preview or download.',
    parameters: executionOptions,
    returns: 'A promise for a Blob with the output codec’s MIME type.',
    example: `${browserPhoto}
const preview = await photo.autoOrient().resize({ width: 350 })
  .jpeg({ quality: 80 }).toBlob()
const form = new FormData()
form.append('photo', preview, 'preview.jpg')
console.log(preview.type, preview.size, form.has('photo'))`,
    expected:
      'Prints `image/jpeg 20537 true` with 0.26.0. The form contains the preview and is ready to upload.',
    pitfall:
      'Choose an encoder before calling `toBlob()`. Changing the filename in FormData does not change the file format.',
    memory:
      'The library collects the encoded bytes and copies them into a Blob. Resize before encoding to keep the output small.',
    related: ['to-uint8-array', 'from-canvas', 'encode-to-size'],
    source: 'src/image-core.ts',
    runtime: 'Browser',
    guide: { href: '/guides/#browser', label: 'Preview an upload in the browser' },
  },
  {
    id: 'to-sink',
    name: 'toSink',
    signature:
      'toSink(sink: ImageSink, options?: ImageWriteOptions): Promise<ImageWriteInfo | undefined>',
    summary:
      'Consume encoded chunks as the encoder writes them. For example, calculate a file hash without keeping the whole output.',
    parameters: [
      {
        name: 'sink',
        type: 'ImageSink',
        description:
          'Provide async methods `write(chunk)`, `close()` and `abort(reason)`. Finish each write before resolving its promise.',
      },
      ...executionOptions,
    ],
    returns:
      'After the final write and successful close, the promise resolves to the output details with `resolveWithObject: true`, or to undefined by default.',
    example: `import { createHash } from 'node:crypto'
${jpegLibrary}
const photo = await images.open('photo.jpg')
const hash = createHash('sha256')
await photo.resize({ width: 350 }).jpeg({ quality: 80 }).toSink({
  async write(chunk) { hash.update(chunk) },
  async close() { console.log(hash.digest('hex')) },
  async abort() { hash.destroy() },
})`,
    expected:
      'Prints a 64-character SHA-256 digest beginning with `bbe7ff06` for the resized sample.',
    pitfall:
      'Earlier writes may have succeeded when a later write fails. Discard partial output in `abort()` and publish only after `close()` succeeds.',
    memory:
      'The hash consumes each chunk immediately. If your sink keeps chunks beyond a write, copy them first and account for that storage.',
    related: ['to-file', 'to-buffer', 'to-uint8-array'],
    source: 'src/image-core.ts',
    runtime: 'Node.js',
  },
  {
    id: 'to-file',
    name: 'toFile',
    signature:
      'toFile(path: string, options?: ImageFileOptions): Promise<ImageWriteInfo | undefined>',
    summary: 'Write an encoded image to a local path in Node.js.',
    parameters: [
      {
        name: 'path',
        type: 'string',
        description:
          'A new output path in an existing directory. Relative paths start at the process working directory.',
      },
      ...executionOptions,
    ],
    returns:
      'After the file closes, the promise resolves to the output details with `resolveWithObject: true`, or to undefined by default.',
    example: `${jpegLibrary}
const photo = await images.open('photo.jpg')
await photo.autoOrient().resize({ width: 350 }).jpeg().toFile('thumb.jpg')

const saved = await images.open('thumb.jpg')
const { format, width, height } = await saved.metadata()
console.log(format, width, height)`,
    expected: 'Creates `thumb.jpg`, reopens it and prints `jpeg 350 216`.',
    pitfall:
      'The encoder sets the format, so `photo.jpeg().toFile("thumb.png")` still writes JPEG bytes. To save a PNG, register `pngCodec` alongside `jpegCodec` and use `photo.png().toFile("thumb.png")`. Use a different path from your input. An existing file can be overwritten or removed on failure. Browsers should use `toBlob()`.',
    memory:
      'Writes chunks to disk without collecting the full encoded file in a return buffer. The codec and transforms still need working memory.',
    related: ['open', 'jpeg', 'to-sink', 'to-blob'],
    source: 'src/image-core.ts',
    runtime: 'Node.js',
    guide: { href: '/resize-image-nodejs/#file', label: 'Make a thumbnail on disk' },
  },
]
