# Write a calibrated OME-Zarr stack

Use `purejsimage/scientific/writers/ome-zarr` for one regular
multichannel image with calibrated X, Y and Z axes. A separate
`purejsimage/scientific/writers/ome-zarr/node` adapter creates a local
directory. These application APIs are provisional.

## Try a small Leica file

Use Node 26 in the library checkout. Install the repository dependencies
and run `npm run build`. The [example](../examples/verified-measurements/export-stack.ts)
opens the included LIF directly.

```sh
demo=$(mktemp -d)
input=tests/fixtures/scientific-containers/channels.lif
example=examples/verified-measurements/export-stack.ts
node "$example" plan lif "$input" Scan
```

The plan command exits with status 2. Review
`fields` in the JSON. This file contains channel voltages, calibration
evidence and reader metadata that cannot all fit in standard fields.
If the reported treatment is appropriate, run the same selection with
`--report` and a new destination.

```sh
node "$example" plan lif "$input" Scan --report
node "$example" create lif "$input" Scan "$demo/scan.zarr" --report
```

This writes six chunks and verifies each one. The three channels have
two planes each. The source starts at 2 µm and steps down by 4 µm.
The output starts at −2 µm and steps up to 2 µm. It reads the source
planes in reverse order to keep samples at their measured coordinates.

Keep the complete `scan.zarr` directory. Its `purejsimage.json` already
contains the field report and completion receipt. You can use the
command's stdout to inspect the run. A second copy of that output beside
the directory is optional.

## Decide what to keep

[Preflight](../src/scientific/ome-zarr/plan.ts) reads only the descriptor.
It reports the decision and reason for each field. Strict mode refuses
every dropped or sidecar-only field. Report mode accepts those decisions.
Both modes require a supported grid and dtype. A refusal leaves the
source available for native reads.

| Input | Output |
| --- | --- |
| One scalar or intensity at each C, Z, Y, X position | One uncompressed C-order array at `0`, with X varying fastest |
| uint8, uint16, int16, float32 | `\|u1`, `>u2`, `>i2`, `>f4` respectively, preserving the dataset's native bits |
| Linear spatial axes | Positive scale followed by translation. X and Y must increase. Z can descend |
| Spatial length units | Nanometres, micrometres, millimetres, centimetres, metres or angstroms, using NGFF names |
| 2 to 1,024 indexed or labeled channels | Same order, labels and 24-bit RGB colors. Missing labels use the index and missing colors use white |
| Display windows | Full integer range or 0 to 1 for float32. Display hints never clip stored values |
| Original axis and component annotations | Recorded in `purejsimage.json`, including calibration evidence when supplied |
| Scientific missing-value marker | Recorded in the sidecar. Standard readers see the original samples without a mask |
| Storage fill | Use zero for padding and write every chunk. Fill alone says nothing about missing measurements |
| Other reader metadata | Omitted. Retain the original data for details such as acquisition settings |

An OMERO display color has six hexadecimal digits. A number outside
0 through 16,777,215 has no unambiguous mapping in this profile.
Strict mode refuses it. Report mode lists the affected channel indices,
keeps each original number in the sidecar and uses white for display.

Both modes refuse nonfinite or repeated spatial positions. If converting
a descending Z axis to positive spacing changes a coordinate through
rounding, strict mode refuses it. Report mode gives the largest absolute
difference in the axis unit. The sidecar retains the original coordinates.

The profile uses [NGFF 0.4](https://ngff.openmicroscopy.org/0.4/) and
[Zarr v2](https://zarr-specs.readthedocs.io/en/latest/v2/v2.0.html).
It requires bounded XY rectangle reads. It refuses extra axes, separate
spatial references, inconsistent level-zero calibration, uncalibrated
or irregular grids, label images and pyramids. Check the receipt
before sharing it. Source dataset identifiers and calibration locators
can contain private information. The example uses `primary` as the
input ID and relative OME-Zarr object keys as companion IDs. If you
provide your own open context, use reproducible IDs so moving the same
input preserves the calibration evidence required for resume.

## Write from an open dataset

```ts
import {
  preflightOmeZarrStack,
  writeOmeZarrStack,
} from 'purejsimage/scientific/writers/ome-zarr'
import { createOmeZarrDirectorySink } from 'purejsimage/scientific/writers/ome-zarr/node'

const conversion = { tileWidth: 256, tileHeight: 128 }
const check = preflightOmeZarrStack(dataset.descriptor, conversion)
if (check.status === 'ready') {
  const sink = createOmeZarrDirectorySink(outputDirectory)
  const result = await writeOmeZarrStack(dataset, sink, { conversion, signal })
  console.log(result.verifiedChunks, result.outputBytes)
} else {
  console.log(check.fields)
}
```

Keep the source open and unchanged until the promise settles. The
writer checks the current input, captures its normalized descriptor
and binds the plane reader before opening the sink. It uses that
same reader for identification and writing.

The [browser example](../examples/verified-measurements/memory-zarr.ts)
accepts a File and an explicit sink. Its in-memory sink keeps a copy
of the output, capped at 16 MiB of stored objects. A larger destination
should implement [the sink interface](../src/scientific/ome-zarr/sink.ts)
on storage. Treat borrowed bytes as read-only and consume or copy
each tile before resolving `put`. The writer waits for each operation
before reusing the tile. A sink must own its namespace exclusively,
expose stored keys for verification and publish the exact group
marker atomically. A late cleanup from a closed session must leave
later checkpoints and complete groups intact.

## Resume and verify

For a long run, select `checkpoint` instead of `create` at the start.
Use `--progress` to report chunks on stderr. For example, after
materializing the companion corpus case, run the following from the
library root with a fresh output name.

```sh
example=examples/verified-measurements/export-stack.ts
input=../PureJsImage-corpus/.cache/materialized/scientific/lif/project007-lif/Project007.lif
out=$(mktemp -d)/project.zarr
node "$example" checkpoint lif "$input" MemBlock_2642 "$out" --report --progress
```

If the run stops after writing a complete receipt and before publishing
`.zgroup`, run this command with the same arguments and output path.

```sh
node "$example" resume lif "$input" MemBlock_2642 "$out" --report --progress
```

The first pass computes a SHA-256 digest for every padded tile in
CZYX order. The receipt binds the hash of that ordered digest table
to the selected dataset, reader and version when available, conversion
plan, output metadata, schema and writer version. This identifies the
selected logical stack at the chosen tile size. It makes no assertion
about other series or unrelated bytes in a source container.

On resume the writer compares stored tile bytes with the original
data during that first pass. It checks the exact receipt, metadata,
complete files and even short prefixes before filling a gap. A
conflict anywhere in that checkpoint stops the run before repairs.
Use a fresh directory if the receipt is missing or incomplete.

For each repair the writer reads the original tile again and checks
its digest against the first pass. Node rechecks the file identity
and the entire prefix on the open handle before appending. Files
that were missing at inspection require exclusive creation. A change
during writing can still leave a partial checkpoint.

After all writes the writer rereads every chunk, checks metadata and
publishes `.zgroup` last. Readers should open the group only after that
marker appears. Node requires an existing parent directory and a local
filesystem supporting hard links. Use one writer across processes.
Do not modify the directory during conversion. The adapter rejects
links inside the output tree, existing destinations on creation and
already complete groups on resume. A normal failed `create` removes
the files it created. An abrupt process termination can leave partial
files. The publication marker does not promise recovery from disk failure.

## Budget the work

The default tile is at most 256 × 256. Each edge can be set from
1 to 1,024 samples. Preflight reports the padded payload bytes and
chunk count. The writer holds one tile (up to 4 MiB), up to 2 MiB
of digest data for 65,536 chunks, at most 64 KiB of resume flags,
bounded metadata and readback buffers. When writing the receipt or
a metadata object, the writer gives the sink a separate copy of at
most 1 MiB and keeps the original for readback. The Node adapter tracks
file and directory identities for both resume and cleanup. Allow for reader state,
destination storage and filesystem overhead separately.

A new conversion reads the source twice and the stored data once.
A resume still reads the full logical source once, rechecks completed
files and rereads the source regions it needs to write. The result
reports source tile reads, written chunks including repairs, reused
chunks and final object bytes. These are logical counts. Reader range
requests, cache misses, filesystem allocation and process RSS are
separate measurements.

## Choosing a tile size

On the 512-pixel-wide Project007 Leica stack, a 512 × 512 tile let the
reader combine rows. Conversion took 385 ms, compared with 3308 ms at
the 256 × 256 default. The wider tiles also increased traffic for small
crops. With a held session, virtual access was faster through 100 query
sets including the cost of conversion. Opening the source again on
each set made a saved stack faster by 100 sets. See the
[measured workloads](../benchmark/optimization-log.md#ome-zarr-access-and-conversion)
before choosing a tile size for another layout.
