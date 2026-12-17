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
  <a href="https://purejsimage.com/integrations/astro/"><strong>Package guide</strong></a> ·
  <a href="https://purejsimage.com/docs/">Docs</a> ·
  <a href="https://github.com/PureJsImage/PureJsImage/tree/main/packages/astro">Source</a>
</p>

# Serve JPEG thumbnails on demand with Astro

Use `@purejsimage/astro` to resize imported JPEGs on a Node.js server with native addons disabled while Astro uses Sharp at build time.

## Installation

```sh
npm install astro @astrojs/node @purejsimage/astro
```

npm installs PureJsImage 0.24.x or 0.25.x automatically.

## Usage

Start in an Astro 7 project with Node.js 24.16 or later. Save a [sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg) under `src/`.

```sh
curl -fsS https://purejsimage.com/assets/readme/whole-slide-viewer.jpg -o src/photo.jpg
```

In `src/jpeg-service.ts`, list the images the server may use. Each image is available at widths of 160 and 320 pixels by default.

```ts
import { jpegService } from '@purejsimage/astro'
import photo from './photo.jpg'

export default jpegService({ images: [photo] })
```

Set the build and runtime services in `astro.config.ts`.

```ts
import node from '@astrojs/node'
import { defineConfig } from 'astro/config'

export default defineConfig({
  output: 'server',
  adapter: node({ mode: 'standalone' }),
  image: {
    service: {
      build: { entrypoint: 'astro/assets/services/sharp' },
      runtime: { entrypoint: './src/jpeg-service.ts' },
    },
  },
})
```

Create `src/pages/thumbnail.astro`. Astro calculates the height from the imported image's upright dimensions.

```astro
---
import { getImage } from 'astro:assets'
import photo from '../photo.jpg'

const width = Astro.url.searchParams.get('size') === 'small' ? 160 : 320
const image = await getImage({ src: photo, width, format: 'jpeg' })
---
<img src={image.src} {...image.attributes} alt="Slide viewer" />
```

Build and start the server. Astro uses its build service during development and when prerendering pages.

```sh
npx astro build
HOST=127.0.0.1 PORT=4321 node --no-addons dist/server/entry.mjs
```

Open [the thumbnail](http://127.0.0.1:4321/thumbnail/) and [the small version](http://127.0.0.1:4321/thumbnail/?size=small). With the sample, the browser should request `/_image` and receive JPEGs measuring 320 × 197 and 160 × 99 pixels.

## Options and defaults

Pass these options to `jpegService()`. TypeScript callers can import `JpegServiceOptions`.

| Option | Default | Meaning |
| --- | --- | --- |
| `images` | Required | One or more local JPEG imports. Astro publishes the original files, including their metadata. |
| `widths` | `[160, 320]` | Allowed widths in pixels. A thumbnail cannot exceed the upright source size. |
| `quality` | `80` | Integer from 1 to 100. Use the same value in `getImage()` or omit it there. |
| `maxHeight` | `960` | Maximum thumbnail height in pixels. |
| `maxInputBytes` | `12_000_000` | Maximum file size in bytes. Astro reads the file before this check. |
| `maxPixels` | `24_000_000` | Maximum input width times height. |
| `cacheVersion` | `'2'` | Change this when upgrading the encoder. Use 1 to 64 letters, digits, dots, underscores or hyphens. |

Astro sends a one-year cache lifetime. Each URL includes the hashed source path, output dimensions, quality and cache version. Rebuild after changing the originals or the service settings. Keep the query string in your CDN cache key.

## Limits and errors

The runtime service applies to every on-demand page. Use the default site root and `/_astro/` asset directory, with simple filenames such as `beach-01.jpg`. Use sRGB images and remove private information before building. The service applies EXIF orientation and leaves metadata out of the thumbnail.

Use one width per `getImage()` call. Remote URLs, uploads, crops, layouts that generate several widths, and density lists are unsupported. An unsupported variant throws during page rendering. Astro returns HTTP 400 for a changed or unrecognized query, 404 for a missing source file and 500 if decoding fails or the file exceeds a runtime limit.

The server needs the installed packages and the built client and server directories. Limit concurrent requests because each transform uses CPU and holds the encoded source and output. Progressive JPEGs can also require frame-sized coefficient storage. For a static site, Astro can generate all thumbnails during the build with its [built-in image service](https://docs.astro.build/en/guides/images/).

[Astro image service walkthrough](https://purejsimage.com/guides/astro-image-service/) · MIT
