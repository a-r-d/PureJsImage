# How much does a measurement read?

## Quick Answer

Use `openMeasurementPreview` to try several regions on a stable input.
Each result is **unverified**. To save a result, open a fresh source with
`openMeasurement` and run the chosen request. The default run checks all
input bytes twice, even for a few pixels.

## Try both paths on the same Raman map

These provisional APIs are in the unreleased checkout. Run `npm run build`
after installing the repository dependencies. From the repository root,
use Node.js 26 with the included [920-byte map](../tests/fixtures/scientific-containers/raman.wdf)
and [request](../examples/verified-measurements/raman.json).

```sh
node --input-type=module <<'NODE'
import { readFile } from 'node:fs/promises'
import { FileSource } from 'purejsimage'
import {
  createMeasurementBundle, measurementCosts, openMeasurement,
  openMeasurementPreview, parseMeasurementRequest, verifyMeasurement
} from 'purejsimage/analysis/measurements'

const input = async () => ({
  kind: 'wdf',
  source: await FileSource.open('tests/fixtures/scientific-containers/raman.wdf')
})
const json = await readFile('examples/verified-measurements/raman.json', 'utf8')
const request = parseMeasurementRequest(JSON.parse(json))
const reader = await openMeasurementPreview(await input())
try {
  const point = await reader.readSpectrum(1, 0)
  const preview = await reader.preview(request)
  console.log(point.status, [...point.values])
  console.log(preview.status, [...preview.values.slice(-4)])
} finally {
  await reader.close()
}

const full = await openMeasurement(await input())
try {
  const result = await full.run(await full.plan(request))
  const { files } = await createMeasurementBundle(result)
  console.log(measurementCosts(result, files))
  const replay = await verifyMeasurement(files, { mode: 'original', source: full })
  console.log('Original verified', replay.verified)
} finally {
  await full.close()
}
NODE
```

The first two lines show unverified counts `[2, 12, 22, 32]` and ratios
`[3, 3, 3, 3]`. The last line says `Original verified true`. That check
executes the job again against the bound source. The printed costs cover
only the full opening and first run. The preview and replay are separate.

## Read the counts

`measurementCosts(result, files)` and the [CLI run](measurement-jobs.md#try-the-offline-raman-example)
field `costs` report these logical reads at the `ImageSource` boundary.
A read counts even if a cache supplies every byte.

| Phase in `logical` | Source reads | Bytes | What happens |
| --- | ---: | ---: | --- |
| `metadata` | 17 | 844 | Acquire the reader and inspect the map once |
| `identityBefore` | 1 | 920 | Hash the complete input |
| `revalidation` | 17 | 844 | Reopen metadata and check the saved plan |
| `execution` | 2 | 64 | Read the requested spectra |
| `identityAfter` | 1 | 920 | Hash again and compare |
| `total` | 38 | 3,592 | Open and run once |

For repeated runs, count `metadata` once and add each `logical.run`.
`logical.identity` already sums both passes. The two passes include all
resources used by the job, including required companions. In the
[screened 45-pixel Sentinel-2 test](verified-scientific-measurements.md#sentinel-2-execution-and-verification),
the numerical step read 2,096,388 bytes. The two identity passes alone
read 102,140,428 bytes. Both figures are logical source reads.

- `output.arrayBytes` sums values, masks and any retained samples and
  classes. The Raman example uses 252 bytes. `output.bundleBytes` sums the
  supplied file lengths including metadata and preview. It is null when
  files are omitted. Count before transferring the arrays to another thread.
- `memory.peakManagedKernelBytes` counts live kernel buffers at their peak,
  272 bytes here. Reader storage, output arrays, transport caches and
  process RSS need separate measurements.
- `transport.requests` and `transport.bytes` are unknown here. For HTTP,
  compare `HttpRangeSource.stats` before and after each operation. Record
  `requests` and `transferBytes`, including the initial size probe when
  measuring open. Block reads can fetch more bytes than the reader requested.
  Null means unknown.

## Choose a budget and handle changes

Check `plan.costs` before running. The default identity limit is **512 MiB
per pass** with a 4 GiB ceiling. It applies to the combined resources.
A known overrun rejects planning before either hash or the numerical read.
Opening has its own cost. For example, opening a BCF indexes whole packed
members. A later selection may read zero additional source bytes while
still decoding events. See the [read and memory limits](measurement-jobs.md#inspect-the-cost-before-running).

A preview reuses that open reader and the same numerical kernels. It
enforces the metadata, working, output and numerical read limits. Execution
estimates can be null, for example on Sentinel-2. Use
`preview.observed.execution` for the actual selection. A WDF or BCF map
can support `readSpectrum(x, y)` even when calibrated windows are unavailable.
A null coordinate unit indicates zero-based channel indices.

- Keep the acquisition and companions stable throughout the preview.
  Pass `{ signal }` to cancel a selection. Wait for that call to settle
  before the next call or `close()`. The caller owns the sources.
- A preview skips both hashes and metadata revalidation. It has no job,
  project or subset. The bundle writer and verifier reject it. A final run
  recomputes from its own sources. Its checks cover those bytes only.
- If a resource changes, discard the preview and reopen all sources and
  companions. A cached range can hide a new ETag until the next request.
  Clearing the cache forces a fetch and preserves the old validator.
  A changed validator can then cause a refusal. A path, size, timestamp
  or ETag alone cannot prove a content match.
- To compare with a saved acquisition, use original verification on fresh
  sources. A new run of a matching recipe can give identical ratios even
  after a change outside the region. Original verification also checks
  content identity. Reusing an earlier hash across opens would require a
  trusted immutable version for every resource. This API has no such mode.

## Reproduce the range measurements

```sh
node benchmark/scientific/run-measurement-costs.ts 5
npm test -- tests/measurement-costs.test.ts
```

The [benchmark](../benchmark/scientific/run-measurement-costs.ts) generates
a 33,690,284-byte WDF with 128 × 64 spectra of 1,024 channels. Its SHA-256
is `1b4ee02671691d5d8a4c5fd5d1c96f4f0eccafa0ff999bcebd2b3142952dfba0`.
A private loopback HTTP server checks the digest and the client transfer
totals. Each client uses 256 KiB blocks and a 1 MiB cache. It opens once,
selects an 8 × 4 region, repeats it, moves to another region and returns
after clearing the cache. Every selection checks all seven output planes
and masks against the generator formula.

| Open and four selections | Logical reads | Logical bytes | HTTP requests | Response body bytes | Median ms | Median peak RSS MiB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Unverified preview | 32 | 595,148 | 14 | 3,407,873 | 65.93 | 119.38 |
| Full checks each time | 360 | 270,660,956 | 1,053 | 274,765,153 | 2,949.70 | 181.39 |

Both paths read 114,816 logical bytes per numerical step and produce
2,016 bytes of values and masks with a 2,036-byte managed kernel peak.
The repeat hit four cached blocks in preview mode, so it transferred zero
bytes. After clearing the cache the same selection transferred 1,048,576
bytes. The full run reread the whole map twice per selection.

These are five paired trials on the unreleased branch with Node.js 26.15.0,
Linux and an Intel Core i7-10700. Each mode used a fresh client process
with alternating order. Elapsed time sums the open and four calls, including
planning for full runs. It excludes fixture creation, cache clearing,
correctness checks and bundle creation. Times ranged from 58.85 to 72.07 ms
for previews and 2,940.78 to 2,982.14 ms for full runs. Absolute client peak
RSS includes startup through the last selection. It ranged from 118.12 to
124.73 MiB and 163.58 to 182.76 MiB respectively. The server ran separately.
Transfer counts exclude headers. Remote latency and other cache policies
can change these results.

The [focused tests](../tests/measurement-costs.test.ts) cover budget refusal,
cancellation during a read, retry, changed source bytes, stale ETags and
a changed SAFE metadata companion with identical NDVI values.
