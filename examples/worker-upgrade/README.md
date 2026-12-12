# Upgrade a Cloudflare Worker from PureJsImage 0.17.0 to 0.21.0

Start with the same JPEG previews at quality 80. If you need a hard file size limit,
[worker.ts](worker.ts) uses `encodeToSize()` to try lower qualities down to 45.
The [old handler](legacy.ts) encodes once and rejects oversized results. Updating
the package alone keeps the fixed quality behavior.

## Run locally

Use Node.js 24 from the repository root. A sparse checkout also needs
`docs-astro/public/assets/readme` and `docs-astro/public/fixtures/exif`.

```sh
cd examples/worker-upgrade
npm install
npm run typecheck
npm test
npm run memory
```

[check.ts](check.ts) runs each bundle separately in Miniflare. No Cloudflare
account is needed. Sharp creates test inputs and checks the decoded previews
outside the Worker. Open `.output/preview.jpg` to inspect the sample result.

| Input | Preview | 0.17.0 fixed quality | 0.21.0 with a 100,000-byte limit |
| --- | --- | --- | --- |
| [Sample photo](../../docs-astro/public/assets/readme/whole-slide-viewer.jpg) | 960 × 592 | HTTP 413 | 99,506 bytes at quality 67 |
| Progressive copy at 4000 × 3000 | 960 × 720 | HTTP 413 | 99,916 bytes at quality 54 |
| EXIF orientation 6 and 7 | 384 × 256 | 10,320 bytes each | 10,320 bytes each at quality 80 |

## Use the handler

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

Keep separate PNG and WebP checks if your app accepts those files. Invalid PNG
palette indices can fail even in tolerant mode. Lossless WebP and compressed
WebP alpha need decoder tables beyond the pixel bytes counted by `maxDecodedBytes`.
See the [upgrade guide](https://purejsimage.com/guides/upgrade-from-0-17/) for other formats.

## Compare memory at fixed quality

[memory.ts](memory.ts) runs each browser entry in three fresh Node.js processes
on the same progressive JPEG. Each does one quality 80 encode. On Linux x64
with Node.js 24.16.0, median peak process RSS was 133.3 MiB for 0.17.0 and
115.3 MiB for 0.21.0. All six previews matched byte for byte at 155,602 bytes.

This measurement includes Node.js and excludes Sharp, Miniflare and the quality
search. The search can cache up to 8 MiB of resized samples. Measure your
Worker with concurrent uploads before choosing limits.
