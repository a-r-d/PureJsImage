# Test a PureJsImage upgrade in a Cloudflare Worker

Try progressive JPEG thumbnails, indexed PNG recovery and transparent WebP
with PureJsImage 0.22.0. Miniflare runs the Workers locally in workerd.
Sharp creates the test inputs and checks the results outside the Worker.
You can run the tests without a Cloudflare account.

## Test a migration from patched codecs

Copy just this folder and run these commands inside it with Node.js 24.

```sh
npm install
npm run test:migration
```

The test uses the published package. Look for a 1500 × 2000 JPEG, PNG checks
with and without Adam7, and two 960 × 720 previews labeled `VP8L` and `ALPH`.
The handlers receive fixed test files. For public uploads, limit the request
stream as in [endpoint.ts](endpoint.ts).

To test the same files against the repository source, install dependencies in
the repository root and in this folder. Run `npm run test:checkout` here.
Only that command uses the [source aliases](checkout/tsconfig.source.json).

### Progressive JPEG thumbnails

[worker.ts](checkout/worker.ts) turns an 8000 × 6000 progressive JPEG with
EXIF orientation 6 into a 1500 × 2000 upright preview. The resize permits
quarter-scale decoding. The JPEG decoder still keeps compact coefficients
for the whole photo. [The test](checkout/check.ts) checks every output pixel
with Sharp, including which half of the rotated image is dark.

For this input without an ICC profile, `explainImage()` planned 41,529,720
bytes. `encodeWithBudget()` accepted a 64 MiB working limit and rejected
16 MiB. The input and the output sink each have a separate 2 MiB limit.
Preserving an ICC profile falls outside the memory planner. The test uses
`keepIcc()` separately and checks the profile bytes.

### Indexed PNG recovery

Register the recovery codec only where you accept damaged files.

```ts
import { createPngCodec } from 'purejsimage/codecs/png'

const png = createPngCodec({
  invalidPaletteIndex: 'opaque-black',
  maxExtraInflatedBytes: 4,
})
```

The test allows one extra four-byte scanline. It checks that valid pixels
keep their alpha and missing palette entries become opaque black, with and
without Adam7. An allowance of three bytes gives `LIMIT_EXCEEDED`. The default
codec and `tolerantDecoding: false` reject this file. A missing palette or a
bad zlib checksum still fails with recovery enabled.

### WebP with transparency

[The WebP Worker](checkout/webp.ts) sets `maxWebpHuffmanBytes` to 2 MiB
alongside its input, pixel and decoded byte limits. [The test](checkout/webp-check.ts)
checks lossless WebP and lossy WebP with compressed alpha. It compares
all 1600 × 1200 RGBA pixels with libwebp through Sharp, produces a 960 × 720
JPEG and checks that a one-byte table limit rejects both files.

On both fixtures, the direct resize produced the same JPEG bytes as a round
trip through `toRaw()` and `fromRaw()`. Keep the RGBA buffer if you edit pixels.
A 2000 × 1250 image needs 10,000,000 bytes for that buffer alone. For previews,
resize the opened image directly.

```ts
const jpeg = await image
  .resize({ width: 960, height: 960, fit: 'inside', withoutEnlargement: true })
  .jpeg({ background: '#ffffff', quality: 80 })
  .toUint8Array()
```

Run your own files under concurrent load before removing downstream patches.
These local checks do not measure deployed Worker memory.

## Compare JPEG previews in 0.17.0 and 0.21.0

Start with the same JPEG previews at quality 80. If you need a hard file size limit,
[worker.ts](worker.ts) uses `encodeToSize()` to try lower qualities down to 45.
The [old handler](legacy.ts) encodes once and rejects oversized results. Updating
the package alone keeps the fixed quality behavior.

### Run the comparison

Use Node.js 24 from the repository root. A sparse checkout also needs
`docs-astro/public/assets/readme` and `docs-astro/public/fixtures/exif`.

```sh
cd examples/worker-upgrade
npm install
npm run typecheck
npm test
npm run memory
```

[check.ts](check.ts) runs 0.17.0 as `purejsimage-old` and aliases the imports
in [worker.ts](worker.ts) to `purejsimage-021` (0.21.0). These versions reproduce
the original comparison. Open `.output/preview.jpg` to inspect the sample result.

| Input | Preview | 0.17.0 fixed quality | 0.21.0 with a 100,000-byte limit |
| --- | --- | --- | --- |
| [Sample photo](../../docs-astro/public/assets/readme/whole-slide-viewer.jpg) | 960 × 592 | HTTP 413 | 99,506 bytes at quality 67 |
| Progressive copy at 4000 × 3000 | 960 × 720 | HTTP 413 | 99,916 bytes at quality 54 |
| EXIF orientation 6 and 7 | 384 × 256 | 10,320 bytes each | 10,320 bytes each at quality 80 |

### Use the handler

Copy [worker.ts](worker.ts) and [endpoint.ts](endpoint.ts) into your Worker.
Install `purejsimage@0.21.0` and add `@cloudflare/workers-types` as a dev dependency.
The [sample tsconfig](tsconfig.json) keeps TypeScript's default DOM types for
the browser entry. Worker-only type libraries can report missing Canvas types
in the 0.21.0 declarations. The handler runs without Canvas APIs.

Send the JPEG as the POST body with `Content-Type: image/jpeg`. Both handlers
limit uploads to 2,000,000 bytes and 12 million pixels, apply EXIF orientation
and fit the preview inside 960 × 960 without enlarging it.

Check `X-Quality` and `X-Attempts` on successful responses. Both large previews
took ten attempts. If no attempt fits, the handler returns HTTP 413. The tests
also cover oversized uploads, empty bodies, mislabeled PNGs and truncated JPEGs.

In 0.21.0, keep separate PNG and WebP checks if your app accepts those files. Invalid PNG
palette indices can fail even in tolerant mode. Lossless WebP and compressed
WebP alpha need decoder tables beyond the pixel bytes counted by `maxDecodedBytes`.
See the [upgrade guide](https://purejsimage.com/guides/upgrade-from-0-17/) for other formats.

### Compare memory at fixed quality

[memory.ts](memory.ts) runs each browser entry in three fresh Node.js processes
on the same progressive JPEG. Each does one quality 80 encode. On Linux x64
with Node.js 24.16.0, median peak process RSS was 133.3 MiB for 0.17.0 and
115.3 MiB for 0.21.0. All six previews matched byte for byte at 155,602 bytes.

This measurement includes Node.js and excludes Sharp, Miniflare and the quality
search. The search can cache up to 8 MiB of resized samples. Measure your
Worker with concurrent uploads before choosing limits.
