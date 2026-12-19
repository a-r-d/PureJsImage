# HDF5 chunk cache for repeated reads

## Quick Answer

When several selections touch the same compressed HDF5 chunks, keep the
file open and set `decodedChunkCacheBytes`. In this example a 36-byte
cache cuts five Deflate decompressions to three. The five returned counts
stay **8, 10, 9, 20, 11**.

## Reproduce the five reads

With Node.js 26, [install the unreleased local tarball](/cli/#install-from-a-local-tarball).
This example needs the new cache options, which are absent from the
published 0.27.0 package. Download [hdf5-cache.ts](/measurements/v1/hdf5-cache.ts)
and [signal.nxs](/measurements/v1/signal.nxs) into the install directory.

```sh
node hdf5-cache.ts signal.nxs
```

The 9,048-byte NeXus file contains a synthetic 2 × 3 × 4 array at
`/entry/data/counts`. A sample at `[z, y, x]` equals `12*z + 4*y + x`.
Each 1 × 3 × 2 chunk holds six little-endian uint16 samples, or 12
decoded bytes. Reading just one sample still requires decoding its chunk.

The script opens a fresh file for each budget. It checks all five values
and verifies that closing the file releases the retained bytes.

| Budget | Inflations | Hits |
| --- | ---: | ---: |
| Off | 5 | 0 |
| 11 bytes | 5 | 0 |
| 12 bytes | 5 | 0 |
| 24 bytes | 4 | 1 |
| 36 bytes | 3 | 2 |

The visits touch chunks A, B, A, C, B in order.

- **11 bytes** cannot hold a chunk. At **12 bytes**, each new chunk
  evicts the previous one. Both budgets still require five inflations.
- **24 bytes** holds two chunks. The third visit reuses A. Loading C
  then evicts B, the least recently used chunk. The last visit must
  decode B again.
- **36 bytes** holds all three. The last visit finds B in the cache.

## Choose a cache option

Omit the option to leave decoded caching off. To enable it, pass a
positive safe integer in bytes. Zero is invalid.

- In `openHdf5File(source, options)` from
  `purejsimage/scientific/readers/hdf5`, set `options.decodedChunkCacheBytes`.
- In `ScientificReaderRegistry.open(context)` from
  `purejsimage/scientific`, set `context.hdf5ChunkCacheBytes`.

The registry option applies to the [generic HDF5 reader](/scientific-formats/#purejsimage-hdf5),
[Delmic](/scientific-formats/#purejsimage-delmic), [HSpy](/scientific-formats/#purejsimage-hspy)
and [EIGER](/scientific-formats/#purejsimage-eiger). EIGER shares one budget
across selected companion files. The same option reaches chunked datasets
in the NeXus, NetCDF-4, Imaris, BDV, DATX, H5OINA, MATLAB 7.3, MINC 2
and ODIM H5 readers. Readers that handle files separately, including NCEM
and Velox EMD, skip the registry cache.

For the sample, this direct read returns 8. Use the byte order and
sample type from your own dataset before interpreting a block.

```ts
import { FileSource } from 'purejsimage'
import { openHdf5File } from 'purejsimage/scientific/readers/hdf5'

const source = await FileSource.open('signal.nxs')
const file = await openHdf5File(source, { decodedChunkCacheBytes: 36 })
try {
  const selection = { start: [0, 2, 0], shape: [1, 1, 1] }
  for await (const { data } of file.readDataset('/entry/data/counts', selection)) {
    console.log(new DataView(data.buffer, data.byteOffset, data.byteLength).getUint16(0, true))
  }
} finally {
  file.close()
}
```

## Size the cache

Multiply the native chunk dimensions by the element size in bytes.
Budget for all chunks that must remain available until their next use.
A chunk larger than the cache can still decode within the read limits.
The cache skips that chunk. Each cache holds up to 4,096 entries.
One decoder serves up to 32 active and queued reads. If you hit the
pending read limit, reduce concurrency.

The byte budget covers retained decoded chunks. Also allow for metadata,
the chunk index, encoded bytes, filter scratch, the current decoded chunk
and returned blocks. The direct reader defaults to a 256 MiB limit each
for live encoded bytes, decoded chunk size, filter scratch and output
block size. Lower these with `reads.maxLiveEncodedBytes`,
`reads.maxDecodedChunkBytes`, `reads.maxFilterScratchBytes` and
`reads.maxOutputBlockBytes`. A larger cache cannot override those limits.
For chunks that exceed the available memory, rewrite with smaller chunks
using the source application.

Use an open file for repeated selections, then close it. The keys include
the file, dataset address and native chunk coordinates. Source identity
checks also apply to cache hits. If the original changes, close the file
and reopen it before reading again.

## Measure transfers separately

The [evidence API](/api/#entry-evidence) reports several different costs.

- Count completed `hdf5-inflate` operations to see how often the reader
  decompressed Deflate data. A missing chunk can cause a cache miss
  without an inflation.
- Use the `hdf5-chunks` trace scope to distinguish decoded cache events
  from other caches. The `hdf5-decoded-chunks` category tracks retained
  memory. Close the file before calling `session.finalize()`.
- The local file source returned 8,292 logical bytes with caching off,
  8,272 with a 24-byte cache and 8,252 with a 36-byte cache. This includes
  metadata. Physical network transfer is unavailable here.
  On HTTP a separate cache may already hold the compressed bytes. Check
  measured transfer bytes and request counts alongside inflations.

For neighboring channels in HSpy or Delmic data, the
[spectral window planner](/scientific/spectral-windows/) can process
groups of spatial chunks while they fit. Compare your access pattern
with the [reader benchmarks](/scientific/benchmarks/).
