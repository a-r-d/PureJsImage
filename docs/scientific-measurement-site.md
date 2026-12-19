# Scientific measurement workbench

Track the unreleased examples for [the library](https://github.com/PureJsImage/PureJsImage/pull/106)
and [the corpus](https://github.com/PureJsImage/PureJsImage-corpus/pull/3).
The [engineering record](verified-scientific-measurements.md) covers the earlier implementation.
The published 0.27.0 documentation remains separate. These examples use the development build.
Checks apply only to the profiles and inputs named here.

## Tested revisions

The [corpus workflow](https://github.com/PureJsImage/PureJsImage-corpus/blob/94ec36a2838821f6ad795ef6e1c7b572990fca45/.github/workflows/measurements.yml) at `94ec36a` checks [library `4f75bb68`](https://github.com/PureJsImage/PureJsImage/commit/4f75bb68f216b7e728dcd71269fc5f3e9a863c26). This is an unreleased branch preview.

| Local check | Result |
| --- | --- |
| `npm run check:full` and `npm run typecheck:lanes` | 7,820 fast and 229 slow tests passed. Three opt-in tests were off. Both benchmark lanes passed. |
| `npm run test:measurement-site` | 72 passed. Python independently matched the Raman samples, values and masks and all 36 Leica samples from each engine. |
| Packed browser imports | 33 package and measurement checks passed. All 243 browser exports resolved to 870 modules with no CLI or Node imports. A separate Vite app loaded 468 modules without Node shims. The browser TypeScript check passed with no Node types. |
| WebKit compatibility | 395 and 394 passed across two shards. Six tests were skipped. The resize test passed 40 consecutive runs with 60 comparisons each. |
| [Installed command](measurement-cli.md) | The same tarball passed the offline guide on Node 22.21.1, 24.22.1 and 26.15.0. [Earlier artifacts](../tests/fixtures/measurement-v1/README.md) passed all 15 applicable checks using an isolated 0.28.0 verifier. |
| [Corpus runbook](https://github.com/PureJsImage/PureJsImage-corpus/blob/94ec36a2838821f6ad795ef6e1c7b572990fca45/docs/measurement-checks.md) | 95 TypeScript, 49 Python and three companion tests passed. Both implementations passed 8/8 offline cases and 29/29 full cases with cached inputs. |

[Measured costs](measurement-costs.md#reproduce-the-range-measurements), [54 fresh trials](measurement-agent-trials.md) and the [earlier results](#evidence) include the limits and unsuccessful attempts.

[Corpus CI](https://github.com/PureJsImage/PureJsImage-corpus/actions/runs/50534240933) passed, including the existing 0.17 comparison. The [hosted companion job](https://github.com/PureJsImage/PureJsImage-corpus/actions/runs/50534240922/job/155927385500) reported the same compiled tree as the local run, both 8/8 comparisons, all 72 site tests and independent checks of exports from all three engines. It skipped the full sync step by design. The weekly and manual triggers have not run on this branch.

## Review and site structure

- [x] **R1** Confirm the open branches, heads, worktrees, reviews and checks before editing. Repeat before pushing in Q3.
- [x] **R2** Reconcile both repository rules, [architecture](architecture/application-platform.md), [job](measurement-jobs.md) and [stack](ome-zarr-stack.md) guides, [identity](contracts/reproducibility.md), [project](contracts/analysis-project-v1.md) and corpus oracle contracts.
- [x] **R3** Preserve earlier records and maintain this checklist and its supporting evidence.
- [x] **R4** Separate the CodeQL analysis job from its result. Address both file checks, compare the baseline configuration and verify the new result.
- [x] **R5** Review scoped changes and compare portable imports and sizes with the reviewed head. Keep ordinary paths and runtime dependencies unchanged.
- [x] **W1** Build the baseline site and inspect existing tools, navigation, search, mobile layouts and examples.
- [x] **W2** Link the new workflows from the homepage, related formats, guides, API and READMEs. Reach a demo within two clicks.
- [x] **W3** Publish distinct guides for measurements, windows, Raman, EDS, HDF5, stack conversion, verification, CLI, benchmarks and corpus. Test examples and expected values.
- [x] **W4** Reconcile the read-only OME-Zarr viewer with the narrower writer. Regenerate capability surfaces and date historical corpus results.
- [x] **W5** Verify HTML, Markdown, headings, search, indexes, sitemap, downloads and unreleased labels without changing published examples.
- [x] **W6** Ship only deterministic samples with hashes, provenance and rights. Build offline without a corpus checkout.

## Live examples

The examples use W1 and W6. Saved results also depend on P1–P4. Cross-runtime checks use T3.

- [x] **A1** Open an attributed map in a worker. Retain the small exact WDF control and support local files.
- [x] **A2** Link a scaled map, selected and comparison spectra, calibrated axes and a rectangular selection.
- [x] **A3** Drag or type four inclusive windows. Check counts, corrections, masks, switching products, reversed and irregular axes.
- [x] **A4** Coalesce input, cancel stale work and measure bounded previews separately from verified runs.
- [x] **A5** Recover from invalid inputs, keep raw access, download the request, plan, arrays, PNG and bundle and open it in the verifier.
- [x] **A6** Exercise both scan orders, borders, edits, missing calibration, nonfinite data and overlapping windows. Check the tiny 30 / 10 control and independent map positions.
- [x] **B1** Show the real Leica Scan dataset and accept compatible local stacks with selectable channels and depth.
- [x] **B2** Display preflight field decisions, strict refusal, explicit report consent, chunks, padding and budgets.
- [x] **B3** Track identify, write and verify. Pause after a real chunk, resume, cancel and cap memory.
- [x] **B4** Export all files by archive or supported folder. Reopen and compare with the library and Python.
- [x] **B5** Check six chunks, reversed physical Z, three channels, edges and conflicts with changed inputs or plans.
- [x] **D1** Open a direct result, a ZIP or a CLI directory and offer embedded, reference and changed examples.
- [x] **D2** Explain arrays, ROI, units, costs, versions and manifest. Track integrity, subset and original status independently.
- [x] **D3** Show discrepancy details and run a NumPy-only check. Cover lost masks and changed source or calibration.
- [x] **D4** Replay browser downloads in the installed CLI and import CLI and other browsers' files, with and without samples.
- [x] **V1** Verify legible plots, keyboard and touch controls, focus and error handling on narrow and wide screens.
- [x] **V2** Check loading, local file privacy, network isolation, cancellation and cleanup on replacement.
- [x] **V3** Drive the built pages in Chromium, Firefox and WebKit. Assert visible results, downloads and recovery.
- [x] **V4** Inspect loaded, edited, error and dark views at 1440, 1024 and 390 CSS pixels. Correct visual defects.

## Files, distribution and comparisons

- [x] **P1** Freeze the original six WDF, BCF and NDVI bundles with source, rights and test evidence before changes.
- [x] **P2** Reproduce a package-version-only incompatibility in isolation.
- [x] **P3** Record truthful reproducible producer and verifier builds independently of artifact and operation versions.
- [x] **P4** Check the compatibility matrix, structure, selection, identity and pinned replay in TypeScript and Python.
- [x] **T1** Pack the executable with a shebang and executable permissions. Keep checkout commands working.
- [x] **T2** Test help, examples, structured results, diagnostics, budgets, exit codes, cancellation and explicit reader selection.
- [x] **T3** Run the guide from a clean install with spaces on Node 22, 24 and 26. Verify all modes and refusals.
- [x] **C1** Require the eight offline cases, Python regressions and three sibling-corpus tests. Retain the published 0.17 comparison.
- [x] **C2** Pin one tested companion revision after the library push and check actual browser exports with read-only jobs.
- [x] **C3** Prepare manual and weekly checks of 29 inputs. Validate locally and separate missing inputs from incorrect results.
- [x] **C4** Confirm the dated 701 and 713 comparisons, 57 distinct regions and five optical windows across 21 datasets.
- [x] **L1** Separate source reads, identity, execution, memory, output and unknown transport in code and examples.
- [x] **L2** Retain full verification by default. Label and constrain cheaper, unverified previews with no archival claim.
- [x] **L3** Compare repeated range selections. Exercise changes, cancellation, companions and cache invalidation.
- [x] **E1** Following the three demos and P4, test a calibrated spectral reader with real and unitless controls, CLI and independent replay.
- [x] **E2** Stage isolated, fresh first attempts with identical tools and deadlines. Keep scoring outside participant directories.
- [x] **E3** Compare reviewed and revised builds and a tool-neutral control on six tasks. Record counts, refusals, accuracy, time, interventions and available usage.

## Final verification

- [x] **Q1** Run both repository gates, scientific benchmarks, packed checks, development examples and the three browser engines.
- [x] **Q2** Review both diffs and walk through the public site, local inputs, refusals, recovery, terminal replay and independent stack reopening.
- [x] **Q3** Recheck remote heads, update only the existing branches and preserve both PR descriptions and review context.
- [x] **Q4** Inspect the actual new checks, resolve actionable failures and distinguish scheduled from executed work.
- [x] **Q5** Supply revisions, previews, screenshots, runnable instructions, measured results and limits.

## Screenshots from the local build

Run `npm run build`, `npm run docs:build` and `npm run docs:preview`.
Use the preview address printed by Astro. These captures show the
development build. Timings vary by device.

<details>
<summary>Raman map, corrected peaks and the selected wood spectrum</summary>

Open `/scientific/raman/`. Pixel (16, 21) gives a ratio of 1.371996.
The plot uses a cropped and averaged [wood sample by Sultan et al.](https://doi.org/10.5281/zenodo.20675391)
under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
See the [full credit and processing steps](measurement-raman.md#sample-credit).

![Raman workbench with the selected pixel, four intervals and the corrected ratio](measurements/raman-map.png)

</details>

<details>
<summary>Leica conversion after pausing and resuming</summary>

Open `/scientific/ome-zarr-writing/`. Choose report mode, channel C and
the second source plane. Pause after one chunk and resume. Check the
plane at −2 µm and all 36 samples.

![Channel C at minus two micrometres with six chunks checked and the ZIP ready](measurements/leica-conversion.png)

</details>

<details>
<summary>Raman result checked against embedded samples and the original</summary>

Open `/scientific/reproducibility/`. Choose **Replay subset** and
**Use example WDF** to check all three modes.

![Three successful checks and the raw counts for the first pixel](measurements/verified-bundle.png)

</details>

## Evidence

The starting heads were `7568de05` and `d175ac8`. Both branches matched the open drafts.
The [analysis workflow](https://github.com/PureJsImage/PureJsImage/actions/runs/50513660780)
passed. The separate [CodeQL check](https://github.com/PureJsImage/PureJsImage/runs/155865112377)
reported two file access findings and one unmatched configuration. Both
[corpus jobs](https://github.com/PureJsImage/PureJsImage-corpus/actions/runs/50513432163) passed.

**P1–P2.** [Six immutable fixtures](../tests/fixtures/measurement-v1/README.md) preserve 46 files (55,485 bytes) from the reviewed build. Changing only the verifier version to 0.28.0 in an isolated build caused integrity to fail with `Unsupported measurement implementation`. The original package passed `npm test -- tests/measurement-golden.test.ts` on all six.

**W1 and R4.** `npm run docs:build` produced 219 pages on the reviewed head. None of ten inspected entry pages linked to a lab at 390 or 1440 pixels. Reading job files now checks the open handle. The BCF runner validates and measures the same source. `npm test -- tests/measurement-directory.test.ts tests/measurement-golden.test.ts tests/measurement-bundle.test.ts tests/ci-scope.test.ts` passed 43 tests. The 16 × 16 BCF reader benchmark matched both reference digests. Weekly CodeQL keeps its schedule and uses the CI caller so its analysis key matches the PR. The previous main configuration may still appear until the scheduled run is replaced.

**A5 and W4.** An explicitly unitless WDF map now exposes its raw counts by index. Calibrated windows remain unavailable. The OME-Zarr viewer stays read-only and the separate stack writer has its own profile. `npm run capabilities:generate`, `npm run scientific:reader-catalog:generate` and `npm run capabilities:check` completed. The focused WDF and measurement suite passed 80 tests across seven files.

**L1–L3.** [Read costs and trust limits](measurement-costs.md) describe the full two-pass default and an explicitly unverified, nonsavable preview for stable sources. Five fresh-process pairs via `node benchmark/scientific/run-measurement-costs.ts 5` gave identical products and masks for four requests. Preview medians were 65.93 ms and 119.38 MiB peak RSS, versus 2,949.70 ms and 181.39 MiB for full checks. HTTP response bodies totaled 3,407,873 and 274,765,153 bytes. The focused cost, session, NDVI and bundle suite passed 57 tests. The direct API check passed in all three browsers.

**P3–P4.** The [compatibility matrix](../tests/fixtures/measurement-v1/README.md) separates provenance and replay. `node scripts/measurement-build-id.ts --check` reproduced the source hash. With only the verifier metadata at 0.28.0, the source and dist each passed all 15 applicable checks for the six preserved jobs in Node and Chromium, Firefox and WebKit. All refused subset replay for the three reference-only jobs. The Python replay passed all four compatibility tests. The project version remains 0.27.0.

**T1–T3 and L1.** `npm run build`, `npm run typecheck` and `npm run package:types` passed. Clean consumers with spaces in their paths ran the [CLI](measurement-cli.md) on Node 22, 24 and 26, including all three verification modes, failed limits and a signal during output. The installed program reports phase costs. The browser test imported the packed root, browser, scientific, measurement and PNG entries in Chromium, Firefox and WebKit. It encoded a PNG and measured four ratios of 3 without touching Node globals. All eight isolated Node or CLI import regressions failed the pre-tree-shaking check as intended.

**V2.** The API manifest has the preview and cost exports. `npm run analysis:api:check`, `npm run browser:check`, `npm run typecheck` and 150 focused cases passed with reader imports deferred to acquisition. The site loads WDF without the BCF or Sentinel-2 readers. The WebKit worker initially evaluated its entry twice, causing separate spectral registries. An independent worker entry fixed the mismatch. All 15 Raman and EDS page tests passed, including offline replacement and plan reuse.

**W6.** The offline site publishes versioned examples and `/measurements/v1/manifest.json`. [Sultan et al.](https://doi.org/10.5281/zenodo.20675391) licensed the source under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). `node scripts/wood-raman-sample.ts` with the pinned 92,799,313-byte input produced a 2,218,796-byte derivative. An independent NumPy calculation matched all 537,600 binned counts. `npm test -- tests/measurement-archive.test.ts tests/measurement-site-samples.test.ts tests/measurement-evidence.test.ts` passed 11 tests, including the deliberately altered subset.

**W3.** `npm run docs:build` now creates 228 pages. The [workflow](measurement-workflow.md), [window guide](measurement-spectral.md), [HDF5 guide](measurement-hdf5.md) and [CLI](measurement-cli.md) have runnable examples outside the published API reference. Node 22, 24 and 26 produced the same ratio of 3 and trapezoidal integral of 1,025. A 36-byte cache reduced the HDF5 inflations from five to three on the same values. Packed consumer checks exercise both files.

**D1–D3.** The [verifier](measurement-replay.md) checks a stored ZIP or a selected directory. It checks integrity, samples and the original separately. `npm run test:measurement-site -- measurement-verifier` passed 21 cases in three engines. Cases include wrong data with consistent hashes, unknown schemas, changed source or units and a missing mask. The independent WDF recipe ran with only NumPy in Python 3.12 and agreed on the wood sample and all 28 control values and masks.

**A1–A6 and D4.** `npm run test:measurement-site -- measurement-raman measurement-roundtrip` passed 18 tests. Controls include X-fast and Y-fast scans, raw indices, partial BCF, nonfinite values, non-square crops, all seven products, editing and cancelling. The [Raman](measurement-raman.md) control reads 2, 12, 22 and 32 and returns 30 / 10 = 3. Independent wood positions matched. All 18 browser-to-browser exchanges and six packed CLI round trips matched the same plans, NumPy data, masks, project, identity and receipts. Both Python checks passed on the three downloaded embedded results.

**B1–B5.** `npm run test:measurement-site -- measurement-conversion` passed 12 cases. Each browser wrote six default chunks after explicit report mode, with independent Zarr and NumPy agreement on 36 samples including reversed Z. A 111,643,445-byte local LIF resumed and verified 112 chunks. The larger example compared 38,400 preview values. The Chromium conflict test used a real OPFS directory with the native picker substituted. Resume is scoped to the current tab. See [conversion limits](measurement-conversion.md).

**C1, C3 and C4.** Corpus `npm run check:measurements` exercised 34 Python tests, all three sibling evaluations and both offline comparisons (8/8) with the reviewed library. A full cached run passed 29/29 on both sides. Empty external storage produced 21 unavailable cases and exit 1. Commit `dd2c985` retains the 0.17 check. The [pinned coverage summary](../docs-astro/src/data/measurement-corpus.json) preserves 712/713, including one unsupported GSC grid, 57 additional regions and five optical windows across 21 datasets. Five unchanged controls do not count as new coverage. All six documented measurement benchmarks completed their correctness checks.

**W2–W5.** `npm run test:measurement-site -- measurement-discovery measurement-evidence` passed 18 tests across Chromium, Firefox and WebKit. Ten unreleased guides have working HTML and Markdown, index entries, canonical URLs, site search and sitemap coverage. All eight keyboard queries selected the intended first result. The homepage links directly to the Raman map. The versioned 0.27.0 reference remains separate. The OME-Zarr viewer only reads stores. New writing is opt-in. Two source links found by the link scan now point to the generated format IDs.

**E1 core and R5.** Added an explicit `envi` input to the saved peak-ratio path. The [offline example](measurement-jobs.md#measure-wavelengths-from-a-paired-envi-cube) checks a header and one binary. Only uncompressed ENVI Standard int16 and uint16 cubes with 2 to 1,000 bands and explicit nm calibration qualify. Indices remain usable without units. Run `npm run build`, `npm run browser:check`, `npm run typecheck:lanes` and `npm test -- tests/measurement-*.test.ts tests/capability-manifest.test.ts tests/envi.test.ts tests/scientific-*.test.ts` with the evaluation corpus. These passed with 1,490 tests and the optional GDAL command-line check skipped. The manifest, reader catalog, analysis API and documentation checks passed. `npm run size` recorded 477,562 minified measurement bytes against 440,358 at review. ENVI and its data path account for 17,758 bytes in the combined build. Only this optional entry's 465,000-byte ceiling moved to 480,000. Root, execution and common web codec sizes stayed at 28,830, 102,057 and 958,371 bytes. The seven existing public benchmark snapshots passed `npm run benchmark:public:check` before `node scripts/render-documentation.ts --write`. The ignored original reader timing file was unavailable for regenerating the historical benchmark archive.

**E1 public example.** [ENVI usage](measurement-workflow.md#envi) and [replay](measurement-replay.md#verify-an-envi-header-and-binary) now run from a clean local tarball. Corpus commit `241128d` independently matched all 784 values and masks and 1,162 native samples at zero tolerance across BIP, BIL, BSQ and the 978-band PlantCV Headwall dark reference. Both unitless inputs refused calibrated requests. `npm run test:measurement-site` passed 72 checks across the three engines. Its ENVI check loads a fresh CLI result and exercises missing, ambiguous, changed and uncalibrated pairs. A separate three-engine comparison produced the same eight files as the CLI for each of four acquisitions. The next jobs to consider, in order, are arbitrary named windows, more geographic products, surface metrology, FITS photometry and detector measurements.

**V1–V4.** `npm run docs:build && npm run test:measurement-site` passed 72 tests on the actual Astro pages. Each engine ran the local file, offline, cancellation, recovery, keyboard, download and cross-runtime checks. Independent Python comparison matched all 28 Raman values and masks plus 36 calibrated stack samples per engine. Inspected 48 captures at 1,440, 1,024 and 390 CSS pixels including edited, paused, failed and dark states. The phone view hid part of long bounds and broke background labels. Widened the fields, placed corrections beside their controls and repeated all 48 captures. No horizontal overflow or page errors. `npm run test:measurement-site -- measurement-raman` passed all 15 cases after the adjustment. See the [three screenshots](#screenshots-from-the-local-build).

**E2 and E3.** [54 first attempts](measurement-agent-trials.md) in fresh Terra contexts included three groups, three rounds and six tasks. On the same outcome tasks both builds passed 6/6 and the Python control passed 5/6. On the full deliverables the reviewed build passed 12/12 and the revised builds passed 9/12. Two empty diagnostics and an extra pair of reports failed. All first submissions were scored again against corpus `6a2fe5a`. Token counts were unavailable. No participant received a hint. The BCF guide and CLI help now show stderr redirection. `PUREJSIMAGE_EVAL_CORPUS=../PureJsImage-corpus npm test -- tests/measurement-eval.test.ts` passed three tests. The staging recipe reproduced the tarball checksum and a separate practice grade.

**R5 and Q1.** Compared all 181 bundle entries with `7568de05`. The only minified changes were the optional measurement entry (+37,204 bytes), WDF (+154), ENVI (+8), BCF (+4), all scientific readers (+166) and all geographic readers (+8). The unpacked tarball grew from 14,665,475 to 14,702,705 bytes, including CLI help. `npm run package:types` passed on 1,839 packed files. It followed installed browser imports without tree shaking. The CLI, Node filesystem adapters and built-ins were absent. `npm run browser:check` reported the same 4,510,062 bytes and ten default codecs. No dependency was added. Regenerated the package byte counts, formatted two Astro components and checked both diffs. The corpus at `509015b` requires the ENVI and outcome suites. `npm run check` passed 95 tests and the index for 713 cases. Python discovery passed 49 tests.

**Q1 recheck.** The first full run caught a package contract that still expected the old measurement ceiling. Updated its exact expectation and kept the baseline. `npm test -- tests/project-contract.test.ts` passed all 47, and `npm run typecheck:lanes` passed. `npm run docs:examples` passed all 116 examples against a clean checkout and again using `--published` with an independent registry install of 0.27.0. Those counts exclude the development guides. All 33 packed browser, spectral window, cost and verification checks passed in the three engines. The isolated 0.28.0 verifier experiment also passed again on the latest portable code. It honored all 15 applicable checks per build and refused the three missing subsets.

**Q1.** On library `ad5df7a8`, `npm run build`, `npm run check:full` and `npm run typecheck:lanes` passed. This included the capability, reader, API, documentation, package, browser and type checks, 7,809 fast tests and 229 slow tests. Two optional GDAL checks and the live KyFromAbove smoke were off. `npm run bench:scientific:smoke` supported all 146 workloads. `npm run bench:scientific:range -- --workload NAME` covered four latencies each for `envi-hyperspectral-plane`, `ome-zarr-region` and `ome-zarr-sharded-range`. All twelve passed. Ten pairs per mode and layout with `node --expose-gc benchmark/scientific/run-spectral-windows.ts LAYOUT 10` matched all 250 output hashes across `x`, `y`, `bip`, `bil` and `bsq`.

A repeat of `node benchmark/scientific/run-measurement-costs.ts 5` used the same 33,690,284-byte range source and four regions as L3. Median opening plus selection time was 65.23 ms for the unverified preview and 2,909.56 ms for full checks. The preview made 14 requests, transferred 3,407,873 bytes and read 595,148 logical bytes. Full checking made 1,053 requests, transferred 274,765,153 bytes and read 270,660,956 logical bytes. Median peak RSS was 119.23 and 175.41 MiB respectively. The preview cannot save a verified bundle. These local repeats leave the earlier timing snapshots intact.

**Q2.** Built an isolated Git archive and ran the CLI page in a clean directory with spaces. Ran the published example files for WDF, EDS, Sentinel-2, ENVI, spectral windows, HDF5 and Leica against the local tarball. The three browsers passed all 72 site checks. Using `npm run docs:preview`, the homepage and ten guide routes returned 200 and all 25 downloads matched their byte counts and digests. Compared the entire built `/docs/v/0.27.0/` tree with the reviewed site and found no differences.

For a manual check, follow **Raman map** from the homepage and choose **Run and verify**. Download the source, plan and ZIP. Extract it and use the [CLI verification commands](measurement-cli.md#verify-a-result) with the downloaded WDF. On the wood acquisition a new CLI run from that plan reproduced the browser files byte for byte. Independent Python replay with the original matched 29,400 values and masks from 84,000 samples. The separate NumPy recipe matched the embedded subset. The corpus Python original checks for BCF and Sentinel-2 require pinned acquisitions. For the synthetic demos the Python subset checks matched all 42 EDS and 15 NDVI values and masks. The CLI checked the original demo files.

Choosing the partial EDS file explained the missing rows. Restoring the complete map gave 0.6. The [conversion recipe](measurement-conversion.md#reopen-with-python) reopened the resumed browser ZIP with Zarr and returned `[111.25 112.25]`. The independent checks also matched 28 control Raman values and masks and all 36 Leica samples from each of Chromium, Firefox and WebKit. Reviewed the combined changes against `7568de05` and `d175ac8`, the saved [screenshots](#screenshots-from-the-local-build) and the remaining unsupported profiles.

A standalone Vite 8.3.8 production build from the tarball used no checkout aliases. Its 468 package modules contained no Node adapters, CLI, built-ins or browser external stubs. In Chrome 159, Firefox 157 and WebKit 27.2, the root and explicit browser imports shared the same function, PNG encoding returned the expected signature and the control returned four ratios of 3. The permanent [packed import test](../browser-tests/packed-browser.pw.ts) also runs with tree shaking disabled.

**C1, C3, C4 and Q1.** With library [ad5df7a8](https://github.com/PureJsImage/PureJsImage/commit/ad5df7a8425a338bc84cb16f7ebe088b4de93c12) and corpus [509015b](https://github.com/PureJsImage/PureJsImage-corpus/commit/509015b24421869c43593e0fb21449ff23718c5a), the offline smoke and the local full command with `--full --sync` passed all eight and all 29 cases in both implementations. Each run required all 49 Python tests and three companion tests. The 45-case 0.17 baseline matched on Node 22. The [runbook](https://github.com/PureJsImage/PureJsImage-corpus/blob/509015b24421869c43593e0fb21449ff23718c5a/docs/measurement-checks.md) distinguishes local execution from a hosted schedule.

Repeated `npm run report:purejsimage -- --library ../PureJsImage --offline --jobs 2 --output .cache/reports/measurements` against both catalog definitions. The 713 current records matched the earlier full run, including 712 passes and one unsupported GSC grid. On the original catalog at `ed9956d`, all 701 records matched the original library, including 362 ordinary output hashes. Both comparisons exclude elapsed time and peak RSS. The 12 cases expanded later have different evidence by design.

**C2, C3 and Q3.** Updated the existing [library draft](https://github.com/PureJsImage/PureJsImage/pull/106) first and checked its remote revision. The [workflow on the corpus draft](https://github.com/PureJsImage/PureJsImage-corpus/blob/da4461f4a10bce903222f2a9435087981f2c4406/.github/workflows/measurements.yml) pins that exact library commit, `e5c46ee5eb4feb1d584de5aa2174f48e5df24f43`. After the push, both the eight-case and 29-case local comparisons passed again against that revision. Its compiled tree matched the one used for the complete catalogs. We verified the read-only job settings and Bash steps before pushing [corpus da4461f](https://github.com/PureJsImage/PureJsImage-corpus/pull/3). Both descriptions retain their earlier text. The [runbook](https://github.com/PureJsImage/PureJsImage-corpus/blob/da4461f4a10bce903222f2a9435087981f2c4406/docs/measurement-checks.md) explains the pin, browser downloads, bounded sync and transition after merge. The weekly and manual triggers have not run on GitHub.

**Q4, browser compatibility.** On `e5c46ee5`, WebKit failed in [the alpha and astronomy tools](https://github.com/PureJsImage/PureJsImage/actions/runs/50526003352/job/155901767740) and [the scientific explorer](https://github.com/PureJsImage/PureJsImage/actions/runs/50526003352/job/155901767700). Lazy imports could evaluate the worker entry twice. The entry now owns one listener and loads the session in a separate module. The browser example test reads the decoded image before checking its exact size and opacity.

Reproduced the failures on a wide PNG, a FITS export and three scientific reader cases. The three reader cases changed from three failures to three passes. The revised seven cases in `browser-tests/{alpha-debugger,astronomy,docs-examples,ome-zarr,scientific,scientific-velox}.pw.ts` passed in all three engines (21 checks). The existing zoom and pan test also passed twice in WebKit. `npm run typecheck`, `npm run browser:check` and 64 project and CI contract tests passed. The ordinary browser bundle stayed at 4,510,062 bytes.

**R4 and Q4, measurement messages.** On `e5c46ee5` the [analysis job](https://github.com/PureJsImage/PureJsImage/actions/runs/50526003352/job/155901767514) completed. The separate [result](https://github.com/PureJsImage/PureJsImage/runs/155903913891) reported nine annotations and the standalone baseline on main. The two original file annotations were gone. Each measurement worker now checks its private channel, accepts explicit commands and validates each payload before using the session. Example links come from the instrument list. Local files clear the download URL. Two XML tests now change every newline and preserve length.

`npm test -- tests/measurement-worker-commands.test.ts tests/dedicated-worker-message.test.ts tests/measurement-costs.test.ts tests/measurement-ndvi.test.ts tests/measurement-site-samples.test.ts` passed 23 tests. `npm run docs:build` produced 228 pages. With the corpus and export directory configured, `npm run test:measurement-site` passed 72 checks. The independent Python readers checked all 28 Raman values and their masks at zero tolerance and reopened all six chunks and 36 samples of each Leica export from Chrome, Firefox and WebKit.

**R4.** On `578ded9b`, GitHub marked all 11 earlier threads resolved. The [CodeQL analysis job](https://github.com/PureJsImage/PureJsImage/actions/runs/50528967253/job/155911081135) passed. The [separate result](https://github.com/PureJsImage/PureJsImage/runs/155913597020) was neutral with zero annotations. GitHub could not compare the standalone `.github/workflows/codeql.yml:analyze` configuration still present on `main`. The branch sends the weekly job through the same caller as pull requests. This has not run on `main`. No findings were dismissed and no protection settings were changed.

**Q4, optional resize.** On `578ded9b`, [WebKit shard 1](https://github.com/PureJsImage/PureJsImage/actions/runs/50528967253/job/155911081151) timed out twice in the optional resize test. The other jobs passed. We reproduced two stalls in eight local runs and in a separate Vite app with a packed install. Reusing one workspace per stage avoids creating a new WASM memory every time the target size changes. Each live operation owns its storage. Rust frees the previous buffers before reconfiguration. The two idle heaps together can retain at most 4 MiB per accelerator. This limit excludes active jobs and browser overhead. The JavaScript path and the CLI do not load this accelerator.

`npm run wasm:build:resize` and `cargo fmt --manifest-path wasm/resize/Cargo.toml --check` passed. `npm test -- tests/wasm-resize.test.ts tests/resize.test.ts tests/resize-alpha-output.test.ts tests/wasm-jpeg.test.ts tests/wasm-png.test.ts` passed 218 tests. `npm run browser:test -- browser-tests/compatibility.pw.ts -g 'runs scalar and SIMD resize' --project=webkit --workers=4 --repeat-each=40` passed all 40 runs of the expanded 60-comparison test with the same timeout. All 72 selected JPEG, PNG, SIMD and WASM tests passed across three browsers. In the separate WebKit app, all 9,600 thumbnail pairs and 2,400 pairs that alternated small and wide outputs matched byte for byte. The widest target was 4,096 pixels.

`npm run corpus:imazen` matched the baselines for 254 JPEG and 176 PNG files. `npm run corpus:imazen:wasm` checked both scalar and SIMD paths for those files and 225 WebP files. Each variant matched 439 images and 216 structured errors without failures. These check the codecs. The browser test above checks the resizer.

Five paired Node 26.15.0 runs compared packed installs with `578ded9b`. In each process we ran one warmup batch and five timed batches on generated RGBA pixels. These are medians of the five process medians, including output hashing. The small batch repeated widths 1, 3 and 11 sixty times. The larger batch used widths 320, 800 and 1,200 once each.

| Input and batch size | Variant | Time before / after | Peak process RSS before / after |
| --- | --- | ---: | ---: |
| 4 × 3, 180 outputs | Scalar | 27.06 / 10.71 ms | 97.95 / 89.96 MiB |
| 4 × 3, 180 outputs | SIMD | 26.56 / 10.54 ms | 99.24 / 90.03 MiB |
| 1,600 × 1,200, three outputs | Scalar | 115.97 / 114.49 ms | 168.30 / 150.19 MiB |
| 1,600 × 1,200, three outputs | SIMD | 102.34 / 100.27 ms | 168.99 / 144.59 MiB |

All output hashes matched. The larger batch still copied 30,547,200 bytes of rows and 257,512 bytes of coefficients across the WASM boundary. Its largest linear memory stayed at 512 KiB. Median cold read, compile and instantiation time for the module was 0.74 / 0.65 ms for scalar and 0.69 / 0.70 ms for SIMD. The tarball grew by 358 bytes compressed and 1,593 bytes unpacked. Only explicit resize imports can fetch the changed WASM files. The measurement build ID and default browser bytes stayed the same.

**Q1 and Q4, after the resize change.** `npm run check:full` passed 7,820 fast and 229 slow tests, with three opt-in tests skipped. It checked 116 documentation examples and the package with 1,839 files. Both lanes passed `npm run typecheck:lanes`. Both WebKit shards passed `npm run browser:test` with 395 and 394 passes and six skips in all. The packed browser and measurement selection passed 33 tests. All 72 built-site tests passed again. Python matched all 28 values and masks, 16 source samples and six Leica chunks with 36 samples from each browser. The installed guide passed on Node 22.21.1, 24.22.1 and 26.15.0. Against `578ded9b`, only the two resize modules and their shared JavaScript adapter changed in `dist`.

**T1, R5 and Q4, browser imports.** `npm run package:types` now bundles every installed export except the six explicit `/node` paths. With tree shaking disabled it checked 243 browser paths across 870 modules. A separate install failed as expected when an optional entry imported `fs`, `node:fs/promises`, the CLI or its directory helper, even without using the import. The clean install passed again. The 33 package and measurement browser tests passed on Chromium, Firefox and WebKit. The smaller Vite example still uses only the core, browser, PNG, scientific and measurement paths.

**C1–C4 and Q3, latest tested pair.** After pushing library `4f75bb68` we ran the offline and cached full commands in the [runbook](https://github.com/PureJsImage/PureJsImage-corpus/blob/94ec36a2838821f6ad795ef6e1c7b572990fca45/docs/measurement-checks.md). Local and hosted checks reported compiled tree `50be133655836c4421e8d92894fea1f2bad88f87ce41e78ff24b75fc333e1a2f`. On corpus `94ec36a`, `npm run report:purejsimage -- --library ../PureJsImage --offline --jobs 2 --output .cache/reports/measurements-4f75bb68` matched all 713 earlier records, including 362 output hashes and 64 canonical records. We excluded elapsed time and peak RSS. There were 712 passes. Only `geo/gsc/gsc-fakegsc-gsc` was unsupported.

**Q4.** The [library workflow](https://github.com/PureJsImage/PureJsImage/actions/runs/50533998198) passed on `4f75bb68`. The [first WebKit shard](https://github.com/PureJsImage/PureJsImage/actions/runs/50533998198/job/155926826491) passed the expanded resize test. Clean checkouts on Node 22, 24 and 26 all verified the installed CLI and 243 browser exports. The [CodeQL analysis](https://github.com/PureJsImage/PureJsImage/actions/runs/50533998198/job/155926826577) passed. The [separate comparison](https://github.com/PureJsImage/PureJsImage/runs/155928708773) was neutral with zero annotations because the older standalone configuration remains on `main`. All three checks on corpus `94ec36a` passed.

**Q5.** Both drafts now include preview instructions and local results. See the [screenshots](#screenshots-from-the-local-build) and [Raman commands](measurement-cli.md#run-the-raman-example). All four ratios were 3. Integrity, subset replay and original verification passed. The corpus pins the tested implementation above so this checklist update does not require another pin. No release, deployment or publication was made.
