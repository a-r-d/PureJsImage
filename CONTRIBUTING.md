# Contributing to PureJsImage

We welcome contributions, including your first pull request. A clearer example,
a small bug fix or a test that catches a regression can help a lot. If your
change solves a real problem, stays focused and passes the relevant checks,
there’s a good chance we’ll merge it.

You can send a small fix directly. If you pick an issue, check the
[open pull requests](https://github.com/PureJsImage/PureJsImage/pulls) first so you
can build on work someone has already started.

**Discuss new dependencies with a maintainer before adding them.** This includes
packages used only for tests, examples, benchmarks or tooling. See the
[dependency policy](#dependencies).

If PureJsImage has helped you, please [star the repository](https://github.com/PureJsImage/PureJsImage)
and share it with someone who works with images. A short example of what you
built is especially helpful. Both are optional and have no effect on PR review.

## Your first change

Try the [sideways photo recipe](https://purejsimage.com/blog/sideways-phone-photos/)
with a generated image. The repository uses Node.js 26.15.0 and npm. If you use
nvm, run `nvm install` in the repository root to install and select the version
in [`.nvmrc`](.nvmrc). On later visits, run `nvm use`.

From the root of your clone, run

```sh
npm ci
npm test -- tests/orientation-recipe.test.ts
```

The [test](tests/orientation-recipe.test.ts) creates a 1600 × 1200 JPEG with a yellow
square and an EXIF rotation tag. The [recipe](examples/recipes/orientation.ts)
should produce a 300 × 400 portrait with yellow at (100, 75). Two more cases
check crops, including which side of a mirrored photo contains the sun.
All three run without a separate build, browser or photo download.

Have a similar bug? Reproduce it with a small generated image and show the expected
dimensions or pixel values. Keep personal photos and their metadata private.
You can [browse open issues](https://github.com/PureJsImage/PureJsImage/issues)
or go straight to the [pull request checklist](#pull-requests).

### Check a website change

Run `npm run docs:dev` from the repository root. Open `/contributing/` at the
printed address and check that **Copy First test** copies both commands above.
For the built site, run `npm run docs:build` and then `npm run docs:preview`.
Check the same page and your edited page on the preview server.

Stop a foreground server with Ctrl+C. If Astro starts a background server,
use `npm run docs:dev -- stop` or `npm run docs:preview -- stop`.

## Changes that are welcome

Bug fixes and performance improvements are welcome when they:

- include a focused regression test or expand an existing test;
- leave the complete test suite passing;
- include a reproducible before-and-after benchmark when making a performance claim;
- validate output correctness before treating benchmark timing as meaningful; and
- follow the performance, memory, safety, and code-style rules in `AGENTS.md`.

Keep fixes as small and direct as practical. Performance changes should reduce work, memory traffic,
or allocation pressure before adding complexity to a hot path.

## Dependencies

Use the tools already in the repository whenever possible. If a new package
is essential, open an issue first. Explain what it solves, why the existing
tools fall short and what the package adds to installation and maintenance.
Wait for a maintainer to agree before adding it.

Keep approved tools in `devDependencies`. The core `purejsimage` package
ships with zero runtime dependencies. Leave unrelated manifest and lockfile
changes out of your pull request.

## Integration packages

The [integration workspaces](docs/integrations.md) depend on the published
`purejsimage` package. Use public imports and declare the host as a peer.
Pin the host in the workspace's development dependencies to run real tests.
Keep core independent of these packages.

After `npm ci`, run `npm run integrations:check` with Chrome installed.
This builds the packages, tests each host and installs tarballs in temporary
projects outside the checkout. Each package README also appears on the website.
CI checks integrations on workspace, integration tooling, JPEG, PNG, WebP
and full runs. Other jobs can use `npm ci --workspaces=false` to skip the hosts.

## New functionality

Explain why a new feature belongs in PureJsImage and weigh its value against bundle size, memory,
maintenance cost, and API surface.

For functionality proposed for the core or a default entry point, opening an issue or discussion
first is encouraged when the design or bundle impact is significant. It is not required.

If the functionality can live behind a separate explicit import and remain completely excluded from
the default bundle, you are welcome to proceed directly with a pull request. Strongly consider this
modular approach for new transforms, codecs, providers, and other substantial features.

The pure-JavaScript reference implementation remains the default. Optional implementations such as
WASM codecs must never be loaded, bundled, downloaded, or selected unless the application explicitly
imports and registers them.

## Tests and benchmarks

After installing dependencies with `npm ci`, run one related test while you work.
For example, `npm test -- tests/raw-pixels.test.ts` checks the raw pixel API.
Before opening a pull request, run

```sh
npm run check
```

`npm run check` runs the fast test tier. The slow tier holds the JPEG XL encoder searches
listed in `vitest.config.ts`. Run it with `npm run test:slow`, or run `npm run check:full` for both,
when you change JPEG XL encoder, ICC, or color code. `npm run browser:test` runs the heavy JPEG XL
browser parity files in Chromium only, and `npm run browser:test:full` runs them in every browser.

For a quick pixel check, run `npm test -- tests/color-pipeline.test.ts tests/codec-equivalence.test.ts`. It compares
standalone and batched thumbnails, equivalent bit depths, overlays, saved masks and
animation frames. The small inputs live in `tests/fixtures/color/`. Run
`node scripts/generate-color-fixtures.ts` only when changing those inputs.

When adding a grayscale decoder, compare its `window()` output with the same
samples from `Image.fromRaw()`. If the decoder expands samples to fill 8 or
16 bits, set `expandedGrayMax` to the original white level. If conversion
loses precision, return source samples when `displayWindow` is set. Test a
narrow window around two adjacent values and check ordinary decoding too.

### Test JPEG XL

Run `npm test -- tests/jpegxl-metamorphic.test.ts` to compare packed and padded row writes,
bare codestreams and containers. The test checks every decoded sample, including hidden RGB.
The slow tier also compares pixels across encoder searches, optional allocation failures
and changes to invisible colors. Use narrow images that cross group boundaries. Check that
the encoder still reaches the intended search before reducing an input.

Pull requests and branch pushes use compact inputs. Nightly runs, manual CI runs and tags
use the original photo, compression and memory stress inputs. Run those cases locally with

```sh
PUREJSIMAGE_JPEGXL_EXHAUSTIVE=1 npm run test:all -- tests/jpegxl
PUREJSIMAGE_JPEGXL_EXHAUSTIVE=1 npm run browser:test:full -- jpegxl
```

### Measure test time

Use the same Node version, machine and worker count for both runs. Build first. To compare a
single file, pass its path to both commands after `--`.

```sh
npm run build
time npm run bench:tests -- --output .tmp/before.json
time npm run bench:tests -- --baseline .tmp/before.json
npm run bench:tests:slow
```

The reports in `.tmp/tests-fast.json` and `.tmp/tests-slow.json` include each case and file.
Summed test time can exceed wall time when workers run together. The runner's CPU and peak
RSS exclude forked workers. Use the shell's `time` for total user and system CPU time.
Try `--workers 2 --pool threads` to compare with isolated forks.

CI divides the slow files between two runners, each with three workers. Run one half with
`npm run test:slow -- --shard=1/2 --maxWorkers=3`. Add slow files to `vitest.config.ts`
once. Run `npm run bench:tests:slow -- --refresh` to update scheduling estimates after a
complete run. The same flag on `bench:tests` records fast files taking at least five seconds.
Use `PUREJSIMAGE_JPEGXL_EXHAUSTIVE=1` with `--refresh` to record full-size JPEG XL tests
under separate `exhaustive:` keys. Review the change to `scripts/test-durations.json`.
Timings never decide which tests run.

### Which checks will my change run?

CI checks the files in your pull request or the whole push to main. A README edit
runs documentation checks and focused tests. It skips the package build, browser
suites and Pages deployment. CodeQL skips verified Markdown-only changes and
still runs weekly.

The README ships in the npm package. If its byte count changes, run `npm run size`
and then `npm run documentation:write`. Include the generated files in your commit.
The same focused checks apply when only the recorded byte counts change and the
size displayed on the website stays the same.

Adding a test and updating `CHANGELOG.md` runs type, lint and format checks plus the
edited tests. Vitest runs each file in its usual tier. Playwright runs changed specs
in the browsers they support. You can include a guide or example README in the same
pull request. CI will check the documentation too.

If you edit an example with a known test, CI runs that test even when you leave
the test file untouched. An edit to a single Vitest helper can run its direct test consumers.
New examples, shared helpers and ambiguous imports get full CI.
A recipe can add a TypeScript alias for an existing public codec. Other compiler
settings trigger full CI.

Website changes run the Node.js 26 check and browser compatibility tests. For a
codec change or full run, CI also builds and tests the package on Node.js 22 and 24
and checks the benchmark lane types. Browser tests cover Chromium, Firefox and
WebKit. CI selects the affected corpus tests on pull requests. For example, a WebP
change also checks TIFF because TIFF can contain WebP images.

JPEG and JPEG XL changes run both Node test tiers. Shared code, changes
to dependencies, deletions and unknown files trigger full CI. Nightly runs, manual
CI runs and version tags include all browser suites and the complete Imazen corpus.

On main, CI can reuse a successful focused, website or codec run when the merge
has the same files and both parents match the tested merge. If GitHub cannot verify
the match, CI repeats the selected checks. Pages always builds from main when a
change affects the site, including examples embedded in the guides.

The compatibility suite, full runs and focused spec runs need the scientific comparison
harness and pinned fixtures. The pipeline suite needs the package build. The photos suite
builds its own bundle. Install only the browser you need. The Chromium project uses Google Chrome.

```sh
npm run build
npm run fixtures:prepare -- tundra-4000x3000
npm run fixtures:hdf5:prepare
PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci --prefix benchmark/competitors-js
npx --no-install playwright install webkit
```

To reproduce a browser job locally, choose a suite and a browser.

```sh
PUREJSIMAGE_BROWSER_SUITE=compatibility npm run browser:test -- --project=webkit
PUREJSIMAGE_BROWSER_SUITE=jpegxl npm run browser:test -- --project=webkit
PUREJSIMAGE_JPEGXL_EXHAUSTIVE=1 PUREJSIMAGE_BROWSER_SUITE=pipeline npm run browser:test -- --project=webkit
PUREJSIMAGE_JPEGXL_EXHAUSTIVE=1 PUREJSIMAGE_BROWSER_SUITE=photos npm run browser:test -- --project=webkit
```

New files run in `compatibility`. The `jpegxl` suite runs the pipeline, luma and photo tests
together. For full-size runs, CI splits them into `pipeline` and `photos` so the two large
photos run on one worker. Keep the exact results
in `tests/helpers/jpegxl-parity.ts` in sync with the Node slow tests and all three browser engines.
Review changed pixels, compressed bytes and memory use before updating those results.

Before a release, run `npm run compare:release` from a checkout with local release
tags and `tar`. It compares the same tiny images on both versions, using a temporary
copy of the last tagged source. To choose a tag, run `npm run compare:release -- v0.24.0`.
The script reports changes in decoded pixels, dimensions and selected metadata.
For an intentional change, verify the new result independently and record the exact
old and new values for that tag in `scripts/compare-release.ts`.

For releases, run `npm run check:full` once for a given checkout. This includes `npm run check`.
Follow the other validation steps in the release skill, including fuzzing and the full browser
suite where applicable. Both `npm pack --dry-run --json` and `npm pack` rebuild the package without
running the tests again. Publishing from a directory still runs `npm run check`. Publishing a
verified tarball uses the bytes already tested.

Add or update a focused test for every behavior change. Run the narrowest relevant fixture verifier
or benchmark in addition to the full check. Keep benchmark inputs pinned and comparisons equivalent
across engines.

Performance pull requests should report representative wall time and peak RSS. Where relevant, also
report throughput, allocations, output size, and lossy output quality. A fast invalid output is a
failed benchmark.

## APIs, documentation, and changelog

Changes that add or extend public APIs must update the applicable documentation, including the root
README and public `/docs` pages. Keep capability claims precise and document unsupported boundaries.

Codec support has one authoritative source: `capabilities/manifest.json`. Update its summary fields,
checklist lines, and test-evidence paths when codec behavior changes, then run:

```sh
npm run capabilities:generate
npm run capabilities:check
```

Do not edit generated README support tables, codec support pages,
`docs-astro/public/capabilities.json`, the capability map inside
`docs-astro/public/llms.txt`, website capability tables, or generated test expectations
directly. `npm run check` fails when these outputs are stale or when published decoder/encoder
support disagrees with the registered codec objects.

The TIFF library comparison has one typed capability source,
`docs-astro/src/data/library-comparison.ts`, and one checked conformance result,
`benchmark/results/tiff-competitor-conformance.json`. When a compared package version or harness
behavior changes, rerun and regenerate it:

```sh
npm run corpus:tiff:competitors -- --timeout-ms 30000 --memory-mb 512 --concurrency 2
npm run comparison:generate
npm run comparison:check
```

The corpus run is intentionally explicit because it is expensive. `npm run check` validates package
versions, report coverage, evidence references, and generated README and website surfaces so a stale
report cannot be presented as current.

Every pull request must update `CHANGELOG.md`. Add a concise entry under the appropriate heading in
the `[Unreleased]` section. Do not create a release, change the package version, or move entries into
a versioned section. The release manager, Aaron Decker (`a-r-d`), will prepare releases.

## Code and tooling rules

- Follow `AGENTS.md`, including its strict TypeScript, bounded-memory, dependency, test, benchmark,
  and hot-path rules.
- If you use an AI coding tool, instruct it to read and follow `AGENTS.md` before making changes. You
  remain responsible for reviewing its code, tests, documentation, and benchmark claims.
- Do not change formatter or linter settings without discussing the proposal with the maintainer
  first.
- Follow the [dependency policy](#dependencies) even for development tools.
- Do not vendor, copy, or disguise third-party production codec implementations as local code.

## Pull requests

Open pull requests directly against the `main` branch. Before requesting review:

1. Update your branch from the latest `main`.
2. Resolve every merge conflict locally.
3. Run `npm run check`, or `npm run check:full` for JPEG XL encoder, ICC, or color changes, and the
   relevant fixtures or benchmarks.
4. Confirm the documentation and `[Unreleased]` changelog entry are included.
5. Describe the problem, the chosen approach, the validation performed, and any compatibility,
   bundle-size, or memory tradeoffs.
6. Check the manifest and lockfile diff. Link the maintainer discussion for any new dependency.

Keep the pull request focused on one change. If a check fails and you’re
stuck, include the command and error in the PR so we can help.

## License

All contributions are made available under the repository's MIT License. By submitting a pull
request, you agree that your contribution may be distributed under that license.

Questions can be directed to Aaron Decker through [www.ard.ninja](https://www.ard.ninja).
