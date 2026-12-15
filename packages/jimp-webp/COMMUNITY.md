# Propose a Jimp community listing

[Jimp's plugin guide](https://jimp-dev.github.io/jimp/guides/writing-plugins/)
describes the default format factory, ESM, declarations, peer setup, README
example and round-trip tests. The package exports the factory directly at
`@purejsimage/jimp-webp/format` so custom classes can supply their own plugins.
The main entry also creates a class using the application's Jimp installation.

After Aaron publishes the package and separately authorizes outreach, follow these steps.

1. Install the registry version with matching `jimp` and `@jimp/core` versions
   in a clean project. Repeat the README examples and the consumer test on
   Jimp 1.7 and 2.3. Record the versions, alpha results and limits.
2. Check the [community plugins table](https://jimp-dev.github.io/jimp/concepts/formats/#community-plugins)
   and existing [issues and pull requests](https://github.com/jimp-dev/jimp/issues)
   for a previous suggestion. The table has no separate submission form.
3. Follow [Jimp's contributor instructions](https://github.com/jimp-dev/jimp/blob/main/CONTRIBUTING.md).
   On a fork, propose a documentation change to the community table in
   [formats.mdx](https://github.com/jimp-dev/jimp/blob/main/packages/docs/src/content/docs/concepts/formats.mdx).
   Link the published npm package and [author](https://github.com/a-r-d).
   Describe still WebP (`image/webp`), read and write, Node.js, pure JavaScript.
4. Preview the docs, check links and open a focused pull request only with
   authorization. Disclose authorship, link the test results, and explain why
   a Node.js deployment without WebAssembly would use this instead of Jimp's
   [libwebp plugin](https://jimp-dev.github.io/jimp/guides/webp/).
   Record a listing only after the link is visible in the public docs.
