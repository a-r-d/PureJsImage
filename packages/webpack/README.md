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
  <a href="https://purejsimage.com/integrations/webpack/"><strong>Package guide</strong></a> ·
  <a href="https://purejsimage.com/docs/">Docs</a> ·
  <a href="https://github.com/PureJsImage/PureJsImage/tree/main/packages/webpack">Source</a>
</p>

# Set a JPEG size limit in webpack 5

`@purejsimage/webpack` keeps each emitted JPEG within a byte limit without resizing it and fails the build if the photo cannot fit at your minimum quality.

## Installation

```sh
npm install -D webpack @purejsimage/webpack
```

npm installs PureJsImage 0.24.x or 0.25.x automatically.

## Usage

Add `new JpegBudgetPlugin()` to your webpack configuration's `plugins` array. The default limit is 150,000 bytes per JPEG. Keep your existing JavaScript and CSS minimizers.

To try a complete build with Node.js 22 or newer, save this as `build.mjs`.

```js
import webpack from 'webpack'
import JpegBudgetPlugin from '@purejsimage/webpack'

webpack({
  mode: 'production',
  entry: './photo.jpg',
  module: { rules: [{ test: /\.jpe?g$/i, type: 'asset/resource' }] },
  output: { assetModuleFilename: '[name][ext]' },
  plugins: [new JpegBudgetPlugin()],
}, (error, stats) => {
  if (error) throw error
  console.log(stats.toString({ all: false, assets: true, errors: true, warnings: true }))
  if (stats.hasErrors()) process.exitCode = 1
})
```

Run these commands in the same folder. With webpack 5.113.0 and PureJsImage 0.24.0, the 231,879-byte sample produced a 146,786-byte JPEG at 1400 × 864.

```sh
curl -fsS https://purejsimage.com/assets/readme/whole-slide-viewer.jpg -o photo.jpg
node build.mjs
wc -c dist/photo.jpg
```

## Options

Pass a `JpegBudgetOptions` object to change the limit or quality range. For example, use `new JpegBudgetPlugin({ maxBytes: 250_000, minQuality: 65 })` to allow larger files and set a higher quality floor.

| Option | Default | Meaning |
| --- | --- | --- |
| `maxBytes` | 150,000 | Maximum encoded bytes per JPEG, including metadata. |
| `minQuality` | 45 | Lowest JPEG quality to try. |
| `maxQuality` | 90 | First and highest JPEG quality to try. |
| `maxAttempts` | 10 | Maximum encodes per oversized file, from 1 to 100. |
| `maxPixels` | 24,000,000 | Maximum input width times height. |
| `maxInputBytes` | 12,000,000 | Maximum encoded input bytes per JPEG. |

Use positive integers. Quality ranges from 1 to 100. Keep `minQuality` at or below `maxQuality`.

## Image handling

The plugin checks JPEG headers and input limits even for files within budget. Those files keep their original bytes, including EXIF. A header check does not prove that every pixel decodes. Remove private metadata before building.

For oversized photos the plugin applies EXIF orientation, preserves compatible ICC profiles and removes EXIF. It keeps the displayed dimensions. A portrait photo stored sideways can swap width and height. Multi-picture JPEGs, including some gain-map photos, cannot be recompressed. Check the result visually before shipping it.

## Build order, cache and hashes

Use webpack 5.113.0 or a compatible later 5.x. The plugin checks emitted `.jpg` and `.jpeg` files, including uppercase extensions and query suffixes. It runs after size minimizers and just before webpack updates content hashes. It checks even files already marked as minimized. Inline data URLs, files copied outside webpack and assets added after this step are outside its scope.

The plugin checks each build's assets again, including when webpack restores modules from its filesystem cache. Changing the budget or PureJsImage version takes effect on the next build. Processing runs one file at a time.

Use `[name].[contenthash:12][ext]` for cacheable URLs. The plugin enables `optimization.realContentHash` when you leave it unset so development builds also update references to changed files. If you explicitly disable it or use fewer than six hash characters, the build fails when a rewritten JPEG needs a new content hash.

## Build errors

An invalid option fails when you construct the plugin. Image errors appear in webpack's build results with the affected filename. If no encode fits, increase `maxBytes`, lower `minQuality` or resize the source before building. A failed build can leave earlier files in `dist`. Deploy only after a successful build.

[webpack asset modules](https://webpack.js.org/guides/asset-modules/) · [MIT license](https://github.com/PureJsImage/PureJsImage/blob/main/LICENSE)
