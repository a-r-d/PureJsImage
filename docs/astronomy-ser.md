# Lunar and planetary imaging with SER

## Quick Answer

Open an astronomical SER video, rank the frames by contrast and average a
selection on the sharpest frame's grid. The [browser demo](https://purejsimage.com/astronomy/planetary/)
can load a public Moon recording or a local file. Use the opt-in
`purejsimage/scientific/astronomy` entry from this branch after `npm run build`.
Electron microscopy SER has a separate reader and an unrelated layout.

After downloading the sample below, run this example with Node 24 from the repository root.

```ts
import { readFile, writeFile } from 'node:fs/promises'
import { openSer, rankSerFrames, stackSerFrames } from 'purejsimage/scientific/astronomy'
import { encodeFits } from 'purejsimage/scientific/writers/fits'

const video = await openSer(await readFile('.tmp/moon/16bit_mono.ser'))
const scores = await rankSerFrames(video)
const best = scores.slice(0, 5).map(frame => frame.index)
const stack = await stackSerFrames(video, best, { maxShift: 6 })
console.log(best) // [13, 10, 11, 9, 14]
const dimensions = [video.width, video.height]
await writeFile('.tmp/moon/mean.fits', await encodeFits({
  dimensions,
  values: stack.data,
  extensions: [{ dimensions, values: stack.coverage, header: { EXTNAME: 'COVERAGE' } }],
}))
```

A browser can pass a File directly. Bundle this code with a page containing an
`<input type="file" accept=".ser">`. Each returned frame owns its sample array.

```ts
import { openSer } from 'purejsimage/scientific/astronomy'

const input = document.querySelector('input')
if (!input) throw new Error('Missing file input')
input.onchange = async () => {
  const file = input.files?.[0]
  if (!file) return
  const video = await openSer(file, { maxInputBytes: 8 * 1024 ** 3, maxFrames: 50000 })
  const frame = await video.readFrame(0, { region: { x: 0, y: 0, width: 1, height: 1 } })
  console.log(video.layout, video.byteOrder, frame.data, frame.timestampUtc)
}
```

## Sample and timestamp conventions

The [SER v3 description by Wilkens and Hahn](https://free-astro.org/images/5/51/SER_Doc_V3b.pdf)
defines a 178-byte header, uncompressed frames and an optional timestamp trailer.

* `openSer` accepts a Uint8Array, ArrayBuffer, Blob, File or ImageSource. The
  default `endianConvention: 'legacy'` interprets flag 0 as little endian and
  flag 1 as big endian for image samples. It matches the two recordings below.
  Use `'spec'` for the published mapping, 1 for little endian. Both mappings are
  in use. Check the recorder settings and inspect `video.endianFlag`. There is
  no reliable way to infer the byte order from the pixel distribution.
* MONO and the RGGB, GRBG, GBRG and BGGR mosaics return a single raw plane.
  RGB and BGR retain interleaved storage order. Color IDs 16 through 19 are
  unsupported. Depths 1 through 8 return Uint8Array. Depths 9 through 16
  return Uint16Array. Values keep their stored alignment even if the header
  overstates the sensor precision. There is no rescaling or demosaicing.
* Pixel and frame indices start at zero. The first pixel is at the upper left.
  `readFrame(index, { region, timestamp: false })` skips the timestamp.
  `video.frames({ start, count })` iterates a contiguous range in order.
  A full-width strip needs one data request. Each row of a narrower crop needs
  a request. Use a cached source when many small remote reads are expensive.
* Times use bigint ticks of 100 ns since 0001-01-01. Zero means unknown.
  `startLocal` has no timezone. Use `formatSerTimestamp` with a nonzero
  `startUtc` or `timestampUtc` to get a UTC string. The reader recognizes
  a trailer by its exact size, even if the start time is absent. It rejects
  nonstandard high timestamp bits, partial frames and incomplete trailers.

## Selecting and combining frames

`rankSerFrames` uses the mean squared horizontal and vertical differences on
the selected region. Each comparison starts at a pixel where both neighbors
exist. The step is two pixels on Bayer data to keep the same color filter.
All three components contribute on RGB and BGR. Scores have units of squared
stored counts. Strong noise or a change in gain can raise this heuristic score.
Compare frames of the same object, field, exposure and gain. Equal scores
favor earlier frames. Supply a common `region` to rank by a particular feature.

`stackSerFrames` accepts distinct indices and the usual stack options. For color
video, specify `channel` in storage order, such as 1 for green. The default
combines corresponding pixels without motion correction. Set `maxShift` from
1 through 16 for whole-pixel translation. Bayer data requires an even radius
and shifts in two-pixel steps. The first selected frame is the reference.
The search minimizes summed squared differences over a central patch up to
96 by 96 pixels, with an equal comparison area for every shift. A returned
`dx` of 2 means the source is sampled two columns to the right. Pixels outside
the moving frame drop out of the coverage count. Uniform regions, rotation,
scale changes and local seeing distortions can defeat this simple model.
Inspect the returned shifts and coverage. This is a basic global alignment.

`rankSerFrames` keeps one region and a score per requested frame. Ranking
and stacking each accept up to 100,000 frames per call. The standard input
limits default to 128 MiB and 1,000 frames. Raise them explicitly for larger
videos. Stack memory includes tile buffers, one input region and the full
stack with its count maps. Use `serFrameSource(video, index, channel)` with
`stackTiles` to consume partial results. Pass an AbortSignal on each operation
that needs cancellation.

## Write a recording

```ts
import { encodeSer, openSer } from 'purejsimage/scientific/astronomy'

const start = 636627955450490000n
const bytes = await encodeSer({
  width: 2, height: 2, layout: 'RGGB', pixelDepth: 16, frameCount: 1,
  frames: [Uint16Array.of(100, 102, 101, 99)],
  startLocal: start, startUtc: start, timestamps: [start],
})
console.log((await (await openSer(bytes)).readFrame(0)).data)
```

Writing accepts 8- or 16-bit samples of the exact frame size. Use
`byteOrder: 'big'` to change sample order and `endianConvention: 'spec'` to
change flag semantics. Header integers and timestamps are always little endian.
Supply at most 40 printable ASCII characters for each text field. Optional UTC
timestamps require one bigint per frame and a positive local start.
`encodeSer` collects a complete file in memory. `writeSer(options, sink)`
accepts a one-pass async iterable with a known count and writes one frame at
a time. The caller owns the optional timestamp array. Both enforce
`maxOutputBytes`, default 128 MiB.

## Real Moon recordings and independent comparison

The source is Rolf Hempel's [PlanetarySystemStacker example videos](https://github.com/Rolf-Hempel/PlanetarySystemStacker/tree/26e94be05612fce012d1bc0b25930d57232aab17/planetary_system_stacker/Videos).
Both identify a ZWO ASI174MM-Cool camera and contain 20 frames. The project
software uses GPL-3.0-or-later. The recordings have no separate license listed.
The repository keeps hashes only. Fetch the original files without preprocessing.

```sh
mkdir -p .tmp/moon
base=https://raw.githubusercontent.com/Rolf-Hempel/PlanetarySystemStacker/26e94be05612fce012d1bc0b25930d57232aab17/planetary_system_stacker
for file in 8bit_mono.ser 16bit_mono.ser; do
  curl -fLSs "$base/Videos/$file" -o ".tmp/moon/$file"
done
node benchmark/astronomy/ser.ts .tmp/moon
```

| Input | Start UTC | SHA-256 |
| --- | --- | --- |
| 8bit_mono.ser, 968 × 608 | 2019-02-17 20:52:36.799 | `8214442ce5d93ccd5118429081dd027e44f1603d645b5f394c16b19e9e0dbbb5` |
| 16bit_mono.ser, 432 × 650 | 2018-05-24 21:52:25.049 | `43820987b37e545ebb2c3fa724699e3dbb70835a474400f3cadcaa53544f8aa0` |

The [verifier](../benchmark/astronomy/ser.ts) checks all 40 decoded frames
against SHA-256 digests from [PlanetarySystemStacker's SERParser 1.1](https://github.com/Rolf-Hempel/PlanetarySystemStacker/blob/26e94be05612fce012d1bc0b25930d57232aab17/planetary_system_stacker/ser_parser.py)
with `SER_16bit_shift_correction=False`. It also checks complete ranking
orders against NumPy 2.3.5. For each raw frame converted to float64, the
reference computes `v = a[:-1, :-1]` and
`np.mean((a[1:, :-1] - v)**2 + (a[:-1, 1:] - v)**2) / 2`.
The verifier replays the returned shifts directly against the recording
bytes and compares every mean and count. This checks the resampling and
combination. The synthetic test covers a known two-pixel shift.

The JSON output separates the 40 by 20 cutout, ranking and stacking times.
Counts cover ImageSource calls and bytes served from memory, including
repeated reads. Input file loading and checksum verification occur outside
those timings. Peak RSS includes the input and oracle checks and is cumulative
within the process. The baseline at `a98a7597` had no astronomical SER workflow.

[Recorded results](../benchmark/astronomy/ser-results.json) include an initial run
and the verification run with the independent frame digests. All 869,344 mean
values and coverage counts matched the original file bytes at the estimated
shifts. The first cutouts used 986 and 1,786 bytes, respectively, each across
22 source calls. The shared Linux host was heavily loaded, with concurrent test
suites during both runs. The timings show substantial variation and are unsuitable
for speed comparisons. RSS is in KiB.
