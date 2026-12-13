# Read and write ASDF numeric arrays

## Quick answer

Use `asdfReader` for numeric arrays with the common ASDF 1.x mapping layout. Uncompressed
arrays support direct region access, including signed sample-aligned strides. Compressed
arrays expand one whole block on first use. Use `encodeAsdf` to save selected native
samples in dense arrays for Python asdf and other ASDF readers.

After `npm run build` on this branch, run the example in Node.js 24 or a browser bundle.

```ts
import { createScientificLibrary } from 'purejsimage/scientific'
import { asdfReader } from 'purejsimage/scientific/readers/asdf'
import { encodeAsdf } from 'purejsimage/scientific/writers/asdf'
import { MemorySource } from 'purejsimage/browser'

const bytes = await encodeAsdf({
  compression: 'zlib',
  arrays: [
    { name: 'image', shape: [2, 3], values: new Float64Array([1, 2, NaN, 4, 5, 6]) },
  ],
})
const library = createScientificLibrary({ readers: [asdfReader] })
const doc = await library.open({ primary: { id: 'example', source: new MemorySource(bytes) } })
const image = await doc.openDataset('image')
for await (const row of image.readPlane({
  displayAxes: ['x', 'y'], fixedIndices: [], x: 1, y: 1, width: 2, height: 1,
})) {
  const view = new DataView(row.data.buffer, row.data.byteOffset)
  console.log(view.getFloat64(0), view.getFloat64(8)) // 5 6
}
await doc.close?.()
```

ASDF shape order follows NumPy. The last dimension varies fastest. The reader maps the
last two dimensions to X and Y and requires explicit fixed indices for higher axes.
A one-dimensional array exposes `readSeries` on `axis0`.

## Storage and memory

- Raw blocks support offsets, shared views and signed byte strides that are multiples
  of the sample size. Strided reads fetch the span from first to last requested element,
  including gaps. Both the physical row span and output block must fit `maxRegionBytes`
  (64 MiB by default).
- The reader recognizes `zlib`, `bzp2` and Python asdf's `lz4` extension. Supply
  `createAsdfReader({ limits: { maxBlockBytes: 32 * 1024 * 1024 } })` to reduce the
  128 MiB default limit on each compressed and expanded block. The read path retains
  one decoded block per document. While loading another block it can hold the previous
  result, compressed bytes, new output and decoder scratch together. Concurrent reads
  may have independent allocations.
- zlib uses the runtime's compression streams. The first-party bzip2 decoder checks
  block and stream CRCs and accepts one BZh member with up to 4,096 nonrandomized
  blocks. Its inverse Burrows-Wheeler transform uses up to 4.5 MB of workspace. The
  LZ4 decoder accepts up to 65,536 chunks per block with Python's big-endian framing
  and little-endian decoded lengths. It needs up to one additional decoded chunk.
- The ASDF `source` field can name a sibling `.asdf` file using a simple ASCII basename.
  The reader requests the first block through `context.companions`. It follows no URIs,
  directories or recursive references. Allow only trusted siblings in your resolver.
  The default maximum is 32 distinct companions. Both source identities are recorded.
- The writer emits an ASDF 1.6 tree of up to 256 top-level arrays with simple, unique
  identifiers. Supply 1 to 8 dimensions, up to one billion samples per array, and
  integer or floating typed arrays through 64 bits. Float16 is read-only. Raw output
  is the default. With zlib, encoded blocks are retained alongside the final file.
  `maxOutputBytes` bounds both the file and each raw block (default 128 MiB).
- ASDF's optional block MD5 is neither checked nor written. The writer omits the
  optional block index, custom metadata, masks, compression extensions and external
  files. The reader accepts only the documented subset of simple YAML mappings,
  numeric scalar fields and standard ndarray tags. Inline arrays, streamed blocks,
  structured dtypes, aliases and arbitrary YAML tags remain unsupported.

## Roman and GWCS boundary

A [Roman data model](https://roman-datamodels.readthedocs.io/) defines application
schemas and tagged metadata. A [GWCS pipeline](https://gwcs.readthedocs.io/) defines
coordinate frames and ordered transformations. This reader implements neither model.
It does not interpret Roman-specific calibration, flags, units or coordinate transforms.
Files containing unsupported tags can fail discovery. No public Roman product has been
validated here. Treat arrays as uncalibrated index grids unless separate metadata establishes
their physical meaning.

## Independent checks

The [ASDF layout](https://www.asdf-format.org/projects/asdf-standard/en/latest/file_layout.html)
and [ndarray schema](https://www.asdf-format.org/projects/asdf-standard/en/latest/generated/stsci.edu/asdf/core/ndarray-1.1.0.html)
define the block headers, source selection and stride semantics. The
[Python asdf implementation](https://github.com/asdf-format/asdf/blob/6.0.0/asdf/_compression.py)
defines its LZ4 extension. The bzip2 stream format follows
[bzip2 1.0.8](https://sourceware.org/pub/bzip2/bzip2-1.0.8.tar.gz).

To reproduce the [oracle hashes](../benchmark/astronomy/asdf-oracle.json), use a
development Python virtual environment and Node.js 24.

```sh
python3 -m pip install 'numpy==2.3.5' 'asdf==6.0.0' 'lz4==4.4.5'
node benchmark/astronomy/asdf-oracle.ts
npx vitest run tests/asdf-reader.test.ts tests/asdf-arrays.test.ts
```

Pass `--write` to the oracle to rebuild the six small fixtures in `tests/fixtures/asdf`.
They use synthetic 12 × 19 signed samples and eight double values. The script adds
two explicit shared views to avoid automatic compaction, then checks them in Python.
It also opens TypeScript output in both raw and zlib modes and checks negative zero,
NaN, infinities and the largest unsigned 64-bit value. Compressed file hashes can
depend on the runtime's zlib version.
