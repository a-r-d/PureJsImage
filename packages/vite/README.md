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
  <a href="https://purejsimage.com/integrations/vite/"><strong>Package guide</strong></a> ·
  <a href="https://purejsimage.com/docs/">Docs</a> ·
  <a href="https://github.com/PureJsImage/PureJsImage/tree/main/packages/vite">Source</a>
</p>

# Limit JPEG size in Vite builds

`@purejsimage/vite` keeps each JPEG that Vite emits within 150,000 bytes by default and fails the build if a photo cannot fit without resizing.

## Installation

```sh
npm install -D vite @purejsimage/vite
```

Use Node.js 22.12 or later and Vite 8.3.8 or a later 8.x release.
npm installs PureJsImage 0.24.x or 0.25.x automatically.

## Usage

Add the plugin to `vite.config.js`.

```js
import { defineConfig } from 'vite'
import jpegBudget from '@purejsimage/vite'

export default defineConfig({
  plugins: [jpegBudget()],
})
```

Save a [sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg) at `src/photo.jpg` and reference it from `index.html`.

```html
<img src="./src/photo.jpg" alt="Sample photo">
```

Run `npx vite build` and check the JPEG in `dist/assets/`. For example,
try a 300 KB photo. A successful build writes at most 150,000 bytes for
that photo. The original file stays unchanged. Set `maxBytes: 1` to see
the build fail and report the filename.

## Options

Pass an options object to `jpegBudget` to change the limit or quality range.

```js
jpegBudget({
  maxBytes: 100_000,
  minQuality: 50,
  maxQuality: 85,
})
```

| Option | Default | Meaning |
| --- | --- | --- |
| `maxBytes` | 150,000 | Maximum bytes per output JPEG. |
| `minQuality` | 45 | Lowest JPEG quality to try. |
| `maxQuality` | 90 | First and highest JPEG quality to try. |
| `maxAttempts` | 10 | Maximum number of encodes per image, from 1 to 100. |
| `maxPixels` | 24,000,000 | Maximum width times height of each input JPEG. |
| `maxInputBytes` | 12,000,000 | Maximum bytes per input JPEG. |

Use positive whole numbers. Quality ranges from 1 to 100. Keep
`minQuality` at or below `maxQuality`. Set both to the same value for
fixed quality. For TypeScript, import the
`JpegBudgetOptions` type from `@purejsimage/vite`.

## Which files are checked?

The plugin processes separate `.jpg` and `.jpeg` assets in production
builds, including photos referenced from HTML, CSS and JavaScript.
Extensions are case insensitive. Development requests, remote URLs,
inlined data and files Vite copies directly from `public/` are outside
the check. Move photos from `public/` to `src/` to include them.

Vite can inline small files. To apply a very small limit to those files,
set `build.assetsInlineLimit` to `0` and remove explicit `?inline` imports.

For files already within the limit, the plugin checks the header and
input limits, then keeps the original bytes. This check does not decode
every pixel. Larger files are re-encoded at their original display size.
The plugin applies EXIF orientation, keeps the ICC profile and removes
other metadata. It rejects multi-picture JPEGs when recompression would
discard additional images.

## Build order and caching

Place `jpegBudget()` last among plugins that change JPEGs. It runs late in
`generateBundle` and checks the written file sizes in `writeBundle`. A
later plugin or deployment script can still change files after the check.
With `build.write: false`, the plugin processes the in-memory bundle only.

For JPEGs above the limit, the plugin adds a fingerprint of the settings
and encoder revision alongside Vite's source hash. Changing the limit or
quality settings updates the asset URL in HTML, CSS, JavaScript and the
build manifest. Keep `[hash]` in custom `assetFileNames` patterns for this
behavior. Explicit filenames stay fixed.

## Build errors

- **No output fit.** Raise `maxBytes`, lower `minQuality` or resize the
  source photo before building.
- **Input too large.** Reduce the source size or adjust `maxInputBytes`
  and `maxPixels` to fit your build machine's memory.
- **Written JPEG exceeds the limit.** Check for a plugin that replaces
  the file after compression. Discard the failed build before deploying.
