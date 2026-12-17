<p align="center">
  <a href="https://purejsimage.com/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://purejsimage.com/assets/brand/purejsimage-accent-for-dark-512.png">
      <img src="https://purejsimage.com/assets/brand/purejsimage-accent-for-light-512.png" width="280" alt="PureJsImage">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://purejsimage.com/">Website</a> ·
  <a href="https://purejsimage.com/integrations/jimp-webp/"><strong>Package guide</strong></a> ·
  <a href="https://purejsimage.com/docs/">Docs</a> ·
  <a href="https://github.com/PureJsImage/PureJsImage/tree/main/packages/jimp-webp">Source</a>
</p>

# Read and write WebP in Jimp

Import `Jimp` from `@purejsimage/jimp-webp` to add still WebP with transparency to Jimp's built-in formats and editing methods.

## Installation

```sh
npm install jimp @purejsimage/jimp-webp
```

Use Node.js 22 or newer. For Jimp 1.7, see [Compatibility](#compatibility).

## Usage

Save this as `thumbnail.mjs` next to `photo.webp` and run `node thumbnail.mjs`.

```js
import { Jimp } from '@purejsimage/jimp-webp'

const image = await Jimp.read('photo.webp')
await image.resize({ w: 640 }).write('thumbnail.webp')
```

Open `thumbnail.webp` to check the 640-pixel-wide result. You can also read a JPEG or PNG and write it as WebP. The plugin uses PureJsImage in JavaScript without native modules or WebAssembly.

## WebP options

Pass options to `write` or `getBuffer`. For example, save a lossless image and create a preview as a Node.js Buffer.

```js
import { Jimp } from '@purejsimage/jimp-webp'

const image = await Jimp.read('photo.webp')
await image.write('copy.webp', { lossless: true })
const preview = await image.resize({ w: 320 }).getBuffer('image/webp', { quality: 72 })
console.log(preview.length)
```

| Option | Default | Effect |
| --- | --- | --- |
| `quality` | `80` | Lossy quality from 1 to 100. Higher values usually produce larger files. |
| `lossless` | `false` | Set to `true` to keep the current RGBA pixels exactly. |
| `effort` | `4` for lossless | Choose 0 to 6 for lossless compression. For lossy output, 6 enables extra search. |
| `nearLossless` | `100` | Requires `lossless: true`. Values from 0 to 99 change RGB values, with the strongest rounding at 0. |
| `lowMemory` | `false` | Limit lossy YUV storage to 144 rows. This can change output pixels and file size. |

Use integers for numeric options. Both modes preserve alpha. WebP output omits EXIF.

With `@jimp/core` 2.3, Jimp keeps the original ICC profile and pixel values together on read. It can write the profile back to WebP. With `@jimp/core` 1.7, PureJsImage converts supported profiles to sRGB on read and Jimp omits the profile on write.

## Custom Jimp classes

If you use [`createJimp`](https://jimp-dev.github.io/jimp/guides/custom-jimp/), add the default export from `@purejsimage/jimp-webp/format` to your formats. Register just one WebP handler.

```js
import { createJimp } from '@jimp/core'
import { defaultPlugins } from 'jimp'
import webp from '@purejsimage/jimp-webp/format'

const WebpOnly = createJimp({ formats: [webp], plugins: defaultPlugins })
const image = await WebpOnly.read('photo.webp')
console.log(image.width, image.height)
```

The `/format` entry skips creating the preconfigured class. Both entries export the same default format factory, `createWebpFormat` and the TypeScript types `WebpOptions` and `WebpLimits`.

## Upload limits

By default, the plugin accepts up to 16,000,000 compressed WebP input bytes and 20,000,000 pixels on WebP read or write. Pass positive integers to `createWebpFormat` to change these limits for a class.

```js
import { createJimp } from '@jimp/core'
import { defaultPlugins } from 'jimp'
import { createWebpFormat } from '@purejsimage/jimp-webp/format'

const webp = createWebpFormat({ maxInputBytes: 2_000_000, maxPixels: 1_000_000 })
const Upload = createJimp({ formats: [webp], plugins: defaultPlugins })

export async function avatar(buffer) {
  const image = await Upload.read(buffer)
  if (image.width > 256) image.resize({ w: 256 })
  return image.getBuffer('image/webp', { lossless: true })
}
```

Jimp buffers the input before detecting its format. Limit upload bytes before calling `read` and pass the Buffer directly. Never pass an untrusted URL or path. Other formats have their own limits.

Jimp holds the full RGBA bitmap. Twenty million pixels need 80 MB plus input, output and codec buffers. Wait for `write` or `getBuffer` to finish before editing the bitmap again.

## Errors

Catch errors from `read`, `write` and `getBuffer`. Reject malformed files and animated WebP, including single-frame animations.

- For `LIMIT_EXCEEDED`, check the compressed byte count and image dimensions.
- For `INVALID_INPUT`, check the file, limits and encoder options.
- For `Unsupported MIME type: image/webp`, check the import. The regular `Jimp` export from `jimp` stays unchanged.

## Compatibility

The plugin is an ES module for Jimp `^1.7.0` or `^2.3.0`. It installs a compatible PureJsImage version (0.24.x or 0.25.x) automatically. npm installs the `@jimp/core` peer. For Jimp 1.7, install `@jimp/core@1.7.0` alongside `jimp@1.7.0` to avoid a second version. If your package manager skips peers, install `@jimp/core` at the same version as `jimp`.

For TypeScript, install `@types/node` as a development dependency. Jimp 1.7 also needs `@types/pngjs`.
