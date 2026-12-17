# Resize local images with Nifra and PureJsImage

Serve JPEG or PNG files through Nifra’s `/_image` route. This example uses
`@nifrajs/core` and `@nifrajs/image` 5.19.0 with PureJsImage 0.25.0.

## Try a rotated photo

Use Node.js 24. Start at the root of a PureJsImage checkout.

```sh
cd examples/nifra
npm install --ignore-scripts
npm test
mkdir photos
cp ../../docs-astro/public/fixtures/exif/orientation-6.jpg photos/
node try.ts
```

The script calls Nifra’s router in memory, writes a 192 × 128 `thumb.webp`
and prints `200 304`. Move the thumbnail before running the script again.
The tests cover all eight JPEG orientations, a rotated PNG and an animated PNG.

## Use the backend

- [`backend.ts`](./backend.ts) implements `ImageBackend` on byte arrays.
  It applies EXIF orientation to JPEG and PNG files before measuring and
  resizing them. A 120 × 80 PNG with orientation 6 displays at 80 × 120.
  Requesting a width of 100 returns 80 × 120 because Nifra caps the width
  at the display width. WebP is an output format only here.
- [`handler.ts`](./handler.ts) connects the backend to Nifra’s Node.js
  handler. Give it a dedicated folder of public photos. Remote URLs are
  disabled. Each source can have one frame, up to 2,000,000 bytes and
  4,000,000 pixels. Width is capped at 1,600 pixels and the display width.
- [`try.ts`](./try.ts) connects the route and `selfHostedLoader()`.
  Nifra 5.19.0 returns WebP when `Accept` contains the text `image/webp`,
  even in `image/webp;q=0`. Omit that type to keep JPEG or PNG.

Nifra buffers the source and encoded result. This example admits two source
reads and one transform at a time. Responses vary by `Accept` and allow
public caching for one hour. Nifra computes the ETag from the encoded bytes,
so revalidation still runs the transform even when it returns `304`.

See the [PureJsImage guide](https://purejsimage.com/guides/nifra/) and
[Nifra’s image documentation](https://nifra.dev/docs/images).
