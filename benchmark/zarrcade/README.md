# Open public OME-Zarr slides from Zarrcade

Use this checkout to try a local [Zarrcade](https://github.com/JaneliaSciComp/zarrcade) gallery
with two public slides from [The Jackson Laboratory](https://www.jax.org/)
([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)). The gallery opens the PureJsImage
viewer in a new tab. You can compare the viewer's byte counter with the browser requests.

## Run the gallery

Use Node.js 24, the repository's development dependencies and a local Chrome installation.
Run these commands from the repository root. The gallery goes into the temporary site build.
A new docs build removes it. Keep this preview local.

```sh
npm run docs:build
npx --yes @janelia/zarrcade@3.0.0 init benchmark/.tmp/docs-site/gallery
node benchmark/zarrcade/prepare.ts
npm run docs:preview -- --host 127.0.0.1 --port 4541
```

Open [the gallery](http://127.0.0.1:4541/gallery/). Hover over **JAX 41028** and click the
PureJsImage icon. Then open the details for **JAX 46125** and click **PureJsImage**.
The gallery uses local placeholder thumbnails so the first dataset request comes from the viewer.

The [setup script](prepare.ts) copies the site icon to `icons/purejsimage.svg` and appends this
entry to the gallery's `viewers` array. Keep the existing entries. The URL points to this local
build. Check that your own viewer deployment understands `#url=` before changing the host.

```json
{
  "name": "PureJsImage",
  "icon": "purejsimage.svg",
  "urlTemplate": "http://127.0.0.1:4541/ome-zarr/#url={ENCODED_URL}",
  "enabled": true
}
```

## Check the first view

With the preview running, run the following in a second terminal. The test reads public data
from Google Cloud Storage. It checks the Avivator and Neuroglancer link destinations without
launching those services.

```sh
npx playwright install firefox webkit
node benchmark/zarrcade/verify.ts
```

The [check](verify.ts) uses a fresh browser context for each slide at 1440 × 900 and device
pixel ratio 1. It checks the dimensions, rendered canvas colors, failed tiles, requests,
storage and exact byte counters. These first views matched in Chrome 158, Firefox 157 and
WebKit 27.2 on December 12, 2026.

| Slide | Opened from | Dimensions | Metadata bytes | Shard bytes | Total range bytes |
| --- | --- | --- | ---: | ---: | ---: |
| 41028 | Card | 53,760 × 32,256 | 11,657 | 2,838,872 | 2,850,529 |
| 46125 | Detail page | 38,400 × 38,656 | 11,657 | 2,808,638 | 2,820,295 |

Each view made 56 store requests. There were 14 HEAD requests and 42 range GETs. Of the GETs,
37 returned HTTP 206 and five checks for optional metadata returned 404. The totals count
successful 206 bodies including repeated reads and one-byte probes. They exclude headers,
error bodies, page assets and transport overhead. Different viewports or changed stores can
produce different totals.

The test compares each requested range with `Content-Range` and `Content-Length`, then matches
the sum against the viewer's counters. It also reads the response bodies in Chrome and Firefox.
The WebKit inspector treats these binary shards as UTF-8 text, so that check uses the range
headers and viewer counters in WebKit.

## Use public links only

The store must [allow browser reads and HTTP ranges](../../docs/scientific-ome-zarr.md#remote-whole-slide-viewer).
The viewer rejects credentials, query strings and fragments in the store URL. Keep signed,
private and clinical links out of the gallery. A path can contain sensitive information even if
it passes these checks.

The gallery puts the encoded URL after `#`, so the browser omits it from the viewer page request.
It remains visible in the gallery, address bar, history and copied links. Older `?url=` links
send the query to the web server before the viewer can remove it. The storage provider receives
the store requests directly and can see the browser's IP address and origin.

The viewer disables site analytics and omits referrers and credentials from store reads. The
test checks for unexpected destinations, cookies, Web Storage, IndexedDB and Cache Storage.
The [offline browser tests](../../browser-tests/ome-zarr.pw.ts) also serve the local build under
the production hostname to exercise the analytics condition and reject a mock signed link.
