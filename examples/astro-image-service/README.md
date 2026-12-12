# Astro JPEG thumbnails on Node.js

Use Sharp when Astro prerenders a page. Serve two JPEG sizes with PureJsImage
on the built Node server. This example starts the server with native addons
disabled. It still uses native tools during the build and tests.

## Run the example

Use Node.js 24.16 or later. Copy this folder outside the repo, open the copy
in a terminal and run these commands.

```sh
npm install
curl -fsS https://purejsimage.com/assets/readme/whole-slide-viewer.jpg -o src/photo.jpg
npm test
npm run build
HOST=127.0.0.1 PORT=4321 npm start
```

Open [the large thumbnail](http://127.0.0.1:4321/) and
[the small thumbnail](http://127.0.0.1:4321/?size=small). The sample produced
320 × 197 and 160 × 99 JPEGs at quality 80. [The static page](http://127.0.0.1:4321/static/)
uses a 240 × 148 JPEG created at build time. Astro uses the build service in
development, so use the built server to test PureJsImage.

`npm test` runs strict TypeScript checks and builds temporary sites with
rotated JPEGs. It starts each server on loopback. Sharp checks the decoded
dimensions against the HTML, including cases where a half-pixel rounding
difference would change the height. The tests also check orientation,
invalid variants and the input byte and pixel limits.

## Scope

- [astro.config.ts](./astro.config.ts) selects a runtime service for all
  on-demand pages. [src/jpeg-service.ts](./src/jpeg-service.ts) accepts only
  the imported `src/photo.jpg` and two widths. It expects the default
  `/_astro/` asset directory at the site root and local files.
- Use an sRGB JPEG at least 320 pixels wide after EXIF orientation. The
  thumbnail height must be 1 to 960 pixels. Astro publishes the original file,
  including metadata. Remove private information before building.
- The runtime checks 12,000,000 bytes and 24,000,000 pixels after Astro reads
  the source. This is for known local assets. Keep uploads outside this route.
- Astro sends a one-year cache lifetime for thumbnails. Change the version in
  `query()` if you change the encoder settings or upgrade PureJsImage.
- The example lists everything as dev dependencies. The server imports
  PureJsImage and Astro packages. Keep those packages available at runtime.

See the [walkthrough](https://purejsimage.com/guides/astro-image-service/)
for the config and request flow.
