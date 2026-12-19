# PureJsImage documentation

PureJsImage resizes and converts images in JavaScript. You can use it in a browser or
deploy it on a server without installing native libraries. For a phone photo,
[make a square thumbnail](https://purejsimage.com/docs/) with a sample JPEG, or
[try the converter](https://purejsimage.com/demo/) with a photo from your device.

## Build an application

| Task | Where to start |
| --- | --- |
| Resize, crop or convert a photo | [Node.js examples](https://purejsimage.com/resize-image-nodejs/) · [API reference](https://purejsimage.com/docs/api/) |
| Compress a browser upload | [Set a file size limit](https://purejsimage.com/compress-image-before-upload/) · [Run a Web Worker](browser-support.md) |
| Work with pixels | [Canvas and raw buffers](https://purejsimage.com/raw-pixels/) · [Sample precision](native-precision.md) |
| Check a file format | [Read and write support](https://purejsimage.com/codecs/) · [Detailed checklists](codecs/) |
| Switch libraries | [From ImageScript](migrate-from-imagescript.md) · [From Jimp](https://purejsimage.com/guides/migrate-from-jimp/) · [From Sharp](https://purejsimage.com/guides/migrate-from-sharp/) |
| Read scientific images and maps | [Scientific formats](https://purejsimage.com/scientific-formats/) · [Geographic rasters](geo-architecture.md) · [OME-Zarr](scientific-ome-zarr.md) |
| Measure a region and verify a result (unreleased) | [Interactive examples](https://purejsimage.com/scientific/measurements/) · [CLI from a local tarball](https://purejsimage.com/cli/) · [Offline measurement jobs](measurement-jobs.md) · [Write a calibrated OME-Zarr stack](ome-zarr-stack.md) |

Browse [all guides](https://purejsimage.com/guides/) for framework integrations and
[the examples directory](../examples/) for projects you can run.

## Use the docs in an editor or agent

The [documentation index](https://purejsimage.com/docs/index.json) links each page to its Markdown file.
The `measurementGuides` entries use the unreleased development build.
For a project using npm 0.27.0, use the [published method signatures](https://purejsimage.com/docs/v/0.27.0/index.json)
or [download the full 0.27.0 method reference](https://purejsimage.com/docs/v/0.27.0/api.md).

### Get one example as Markdown

Use the [guide for AI agents](https://purejsimage.com/llms.txt) to check which examples work
with the npm package. Each of these includes the input, code, expected output and limits.

[Node.js thumbnail](https://purejsimage.com/recipes/thumbnail.md) · [Browser upload](https://purejsimage.com/recipes/upload.md) · [Lambda handler](https://purejsimage.com/recipes/lambda.md) · [Jimp avatar](https://purejsimage.com/recipes/jimp.md) · [Sharp preview](https://purejsimage.com/recipes/sharp.md)

## Check performance

See [speed, quality and memory measurements](https://purejsimage.com/performance/).
The [benchmark guide](../benchmark/README.md) explains how to reproduce them.
The [archive](benchmarks.md) covers earlier versions.
Follow the [Node 26 performance plan](node-26-improvements.md) to compare changes across runtimes.

## Work on the library

Start with the [contributing guide](../CONTRIBUTING.md), [architecture](architecture/project-spec.md)
and [roadmap](../ROADMAP.md). For a format change, edit the
[capability manifest](../capabilities/manifest.json) and run `npm run capabilities:generate`
to update the checklists and tables.

When changing the [website examples](../docs-astro/src/data/docs/), run `npm run build` and
`npm run docs:examples` from the repository root. The [documentation trials](evaluations/README.md)
test whether someone new can solve a problem with the published package.
