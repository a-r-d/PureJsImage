# Read and write WebP in Jimp

## Quick Answer

Copy [format.ts](format.ts) into a Node.js TypeScript project and import
`JimpWithWebp` in place of `Jimp`. It keeps the default Jimp formats and plugins.
PureJsImage handles still WebP in JavaScript. Jimp also offers
[a WebAssembly plugin](https://jimp-dev.github.io/jimp/guides/webp/).

## Run the example

Copy this folder to an empty directory outside the repository. In that copy,
use Node.js 24 and npm.

```sh
npm install --ignore-scripts
npm test
curl -fsS https://purejsimage.com/assets/readme/whole-slide-viewer.jpg -o photo.jpg
node dist/thumbnail.js photo.jpg preview.webp
```

[thumbnail.ts](thumbnail.ts) opens a local file, limits the width to 320 pixels
with Jimp, encodes WebP at quality 80, and reopens it. The sample yields a
320 × 197 preview. Choose a fresh output path each time. The command refuses
to overwrite a file. For a lossless encoding of the resized pixels, replace
`{ quality: 80 }` with `{ lossless: true }`.

The example pins Jimp and `@jimp/core` 1.7.0 and PureJsImage 0.21.0. To test
the same files with Jimp 2.3.0, run these commands in the copy.

```sh
npm install --ignore-scripts --no-save jimp@2.3.0 @jimp/core@2.3.0
npm test
node dist/thumbnail.js photo.jpg preview-v2.webp
```

[The checks](check.ts) compile with strict TypeScript, then run the JavaScript
in a separate process with the WebAssembly global hidden. They check every
lossless RGBA byte, PNG resize, lossy alpha, a truncated input, the input byte
limit and animated WebP files with one or two frames. Use the compiled
thumbnail command above. Running TypeScript files directly in Node.js 24
requires WebAssembly.

## Limits

- Use trusted local files for the demo. It reads the entire input before
  format detection. Limit uploads before giving them to Jimp.
- The WebP adapter caps input at 16,000,000 bytes, 4,000,000 pixels and one
  frame. These checks do not cover Jimp's other formats or limit peak memory.
- Jimp holds the full RGBA bitmap. The encoder borrows that memory. Wait for
  `getBuffer()` to finish before you modify the image. Output omits EXIF and ICC
  metadata. This recipe does not handle animation.
- Keep Jimp and `@jimp/core` at the same version. Jimp 1.7 needs `@types/pngjs`
  for strict builds. With `exactOptionalPropertyTypes` enabled, Jimp 2.3.0's
  default PNG plugin declares a frame loop type that conflicts with its core
  types. The example uses standard strict mode.

See the [WebP guide](https://purejsimage.com/guides/jimp-webp/) for the
adapter and troubleshooting steps.
