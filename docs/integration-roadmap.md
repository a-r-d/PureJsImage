# Which PureJsImage integration should come next?

The [webpack](../packages/webpack/) and [Vite](../packages/vite/) plugins
and the [Astro image service](../packages/astro/) make up the second group of packages.
[Try them](https://purejsimage.com/integrations/) with your own photos.
Both build plugins limit each emitted JPEG to 150,000 bytes by default.
The Astro service generates thumbnails for a list of local photos on demand.

The other ten entries are proposals. None of the 13 names below returned a
public package when checked with `npm view` on December 15, 2026.
Recheck before release.

## What people can use today

The table shows rounded npm downloads from **December 8 through 14, 2026**.
Use the [npm downloads API](https://api.npmjs.org/downloads/point/2026-12-08:2026-12-14/image-minimizer-webpack-plugin)
to repeat the lookup. Replace the final package name with either name in a
row, including the scope for [scoped packages](https://api.npmjs.org/downloads/point/2026-12-08:2026-12-14/@jimp/wasm-avif).
The host count includes unrelated uses. Both columns can include automated
builds and transitive installs. Neither measures people asking for a plugin.

| Rank and candidate | Host or related SDK per week | Existing npm option per week | Where a developer would look |
| --- | --- | --- | --- |
| 1. `@purejsimage/webpack` | webpack 78.1M | [image-minimizer-webpack-plugin](https://www.npmjs.com/package/image-minimizer-webpack-plugin) 237K | [webpack plugins](https://webpack.js.org/plugins/) and npm searches for image minimizers |
| 2. `@purejsimage/vite` | vite 317M | [vite-imagetools](https://www.npmjs.com/package/vite-imagetools) 632K | [Vite Plugin Registry](https://registry.vite.dev/guide/discovery) indexes the `vite-plugin` keyword. Review the [preferred name prefix](https://vite.dev/guide/api-plugin#conventions) before choosing a final name. |
| 3. `@purejsimage/astro` | astro 13.9M | [@astrojs/image-napi](https://www.npmjs.com/package/@astrojs/image-napi) 1.3K and [@unpic/astro](https://www.npmjs.com/package/@unpic/astro) 8K | [Astro Integrations](https://astro.build/integrations/) uses [npm keywords](https://docs.astro.build/en/guides/integrations/#integrations-library) such as `astro-integration` and `image` for Images + Media. |
| 4. `@purejsimage/jimp-avif` | jimp 4.5M | [@jimp/wasm-avif](https://www.npmjs.com/package/@jimp/wasm-avif) 75K | [Jimp community formats](https://jimp-dev.github.io/jimp/concepts/formats/#community-plugins) and npm |
| 5. `@purejsimage/hono` | hono 128M | [@lazy-ease/server](https://www.npmjs.com/package/@lazy-ease/server) 68 and [@cf-wasm/photon](https://www.npmjs.com/package/@cf-wasm/photon) 296K | [Hono third-party middleware](https://hono.dev/docs/middleware/third-party) and Workers examples |
| 6. `@purejsimage/fastify` | fastify 25.4M | [fastify-modern-images](https://www.npmjs.com/package/fastify-modern-images) 200 and [@cyb3rcore/sharpify](https://www.npmjs.com/package/@cyb3rcore/sharpify) 34 | [Fastify ecosystem](https://fastify.dev/ecosystem/) and [@fastify/multipart](https://www.npmjs.com/package/@fastify/multipart) examples |
| 7. `@purejsimage/cli` | Standalone | [sharp-cli](https://www.npmjs.com/package/sharp-cli) 102K | npm, [npx](https://docs.npmjs.com/cli/v11/commands/npx/) and CI recipes |
| 8. `@purejsimage/react` | react 295M | [react-image-file-resizer](https://www.npmjs.com/package/react-image-file-resizer) 396K | npm and examples of [custom hooks](https://react.dev/learn/reusing-logic-with-custom-hooks) for uploads |
| 9. `@purejsimage/eleventy` | @11ty/eleventy 345K | [@11ty/eleventy-img](https://www.npmjs.com/package/@11ty/eleventy-img) 45K | [Eleventy community plugins](https://www.11ty.dev/docs/plugins/community/) and `eleventy-plugin` on npm |
| 10. `@purejsimage/next` | next 95.3M | [next-image-export-optimizer](https://www.npmjs.com/package/next-image-export-optimizer) 15K | [Next.js image loader examples](https://nextjs.org/docs/app/api-reference/config/next-config-js/images) and npm |
| 11. `@purejsimage/jimp-jxl` | jimp 4.5M | [@jimp/wasm-jxl](https://www.npmjs.com/package/@jimp/wasm-jxl) 396 | [Jimp community formats](https://jimp-dev.github.io/jimp/concepts/formats/#community-plugins) and npm searches for JPEG XL |
| 12. `@purejsimage/multer` | multer 34.3M | [multer-sharp-s3](https://www.npmjs.com/package/multer-sharp-s3) 1.4K | [Multer storage engine guide](https://github.com/expressjs/multer/blob/main/StorageEngine.md) and npm |
| 13. `@purejsimage/ai-images` | ai 50.6M | [vision-squeezer](https://www.npmjs.com/package/vision-squeezer) 249 | [AI SDK image prompts](https://ai-sdk.dev/docs/foundations/prompts) and npm searches for vision input resizing |

Some comparisons cover only part of the job. Photon is a general image
library for Workers and other runtimes. The Fastify plugins transform
assets for delivery. The Next.js example in the table targets static exports.
For React, Next.js, Multer, the CLI and AI inputs, start with documentation
and npm. The review found no dedicated official directory for these helpers.

## What would justify a package?

The ranking favors a distinct task, a working example, a way to reach
developers and a small test matrix. The gaps below are hypotheses. Revisit
them with [independent usage and feedback](developer-adoption.md) before
starting a second package for the same task.

### Build tools and image services

1. **webpack.** The plugin checks emitted assets after size minimizers.
   [Build tests](../packages/webpack/test/consumer.ts) cover filesystem cache
   hits, stricter limits, display orientation and JavaScript references to
   hashed filenames.
2. **Vite.** The plugin shares webpack’s JPEG size search. Its
   [build tests](../packages/vite/test/consumer.ts) check final output bytes
   and references in HTML, JavaScript, CSS and the manifest. Inline assets
   and public directory copies stay outside this check.
3. **Astro.** The Node.js service handles a list of imported photos. Its
   [server tests](../packages/astro/test/consumer.ts) compare HTML dimensions
   with decoded thumbnails and check that changed options change the URL.
   Static pages keep using Astro’s build service.

### Formats and uploads

4. **Jimp AVIF · medium effort.** Offer a JavaScript option when WASM cannot
   load. Follow the WebP plugin’s format registration and bitmap limits.
   Retest alpha, memory and decode times on each supported Jimp major. Check
   for actual AVIF requests from WebP users before committing to both.
5. **Hono · high effort.** Validate uploaded pixels and return a capped
   thumbnail from a Fetch request in a Worker. Start from the [raw request
   example](../examples/image-endpoints/worker.ts) and [Deno tests](../examples/deno-supabase/).
   Express covers Node middleware. Here, measure Worker CPU and bundle size,
   and retest cancellation and stream limits per runtime.
6. **Fastify · medium effort.** Give a route a decoded image check before
   storage. Match Express limit errors while handling Fastify multipart streams
   directly. Test aborted uploads, unconsumed parts and encapsulation when
   Fastify or its multipart plugin changes.

### Start with an example

7. **CLI · low effort.** Adapt the [Bun command](../examples/bun-attachment/)
   for npm scripts. Return image bytes on stdout and a nonzero exit status
   with no partial image on failure. Test pipes and paths on Windows and Unix.
   Prefer this over separate build plugins if teams only need a CI command.
8. **React · medium effort.** Keep the [worker hook](../examples/react-upload/)
   for forms without Uppy. Check replacement, cancellation, preview cleanup
   and server rendering across React releases. Package it if projects keep
   copying those lifecycle checks.
9. **Eleventy · medium effort.** Try a local image shortcode that verifies
   each `srcset` candidate’s dimensions and bytes. Reuse Astro fixtures.
   Track template escaping and incremental rebuilds. Keep the official image
   plugin where it meets the build requirements.
10. **Next.js · high effort.** Pair a loader with a local asset route and
    fixed widths. The [upload route](../examples/image-endpoints/app/api/thumbnail/route.ts)
    covers POSTs already. Verify cache headers, allowed sources and server
    output after framework upgrades. Check if static export users can use
    the CLI instead.
11. **Jimp JPEG XL · medium effort.** Test a still preview without WASM
    using the WebP registration pattern. Check precision loss at the Jimp
    bitmap boundary and track decode limits. The comparable plugin saw far
    fewer downloads than AVIF, so wait for requests with real files.
12. **Multer · high effort.** The Express package already handles memory
    uploads. Consider a storage engine only if processing before persistence
    cuts peak memory. Measure this against a buffered upload. Test backpressure,
    interrupted writes and deletion of partial files on each Multer update.
13. **AI images · high effort.** Try local validation and a total request
    budget across multiple images, including base64 overhead. Single images
    already have a core byte limit. Track provider input rules and test
    legibility with real tasks before maintaining presets. Smaller files
    alone do not establish token savings.
