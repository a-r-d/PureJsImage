# Verify a saved measurement

## Quick Answer

Open a [Raman map](/scientific/raman/) ZIP or a directory from the
[CLI](/cli/) in the verifier. File integrity runs first. Use **Replay
subset** to recalculate the products from embedded samples. Use **Choose
original** to repeat the measurement against your own acquisition. Your
files stay in this tab. Matching digests cannot tell you who created a
result or whether the instrument was calibrated correctly.

## Try all three checks

The [embedded example](/measurements/v1/raman-embedded.zip) opens with
four valid ratios. Each is 3. Choose **Replay subset**, then **Use
example WDF**. You should see three separate **Verified** labels.

| Check | What a pass establishes | What you need |
| --- | --- | --- |
| Integrity | The file sizes, SHA-256 digests, project, selection, arrays, masks, summary and preview agree. | Every file in the result. |
| Subset | Recalculation gives the same values and validity masks for the saved region. | Embedded samples, including any saved scene classes. Omitted pixels and channels remain unchecked. |
| Original | The source identities match. The same recipe reproduces the products, masks and any saved samples. | The original acquisition and its required companion files. |

Try [reference only](/measurements/v1/raman-reference.zip). It has the
products and masks, so you can inspect the numbers. Subset replay is
unavailable. Supply the [original WDF](/measurements/v1/raman.wdf).

Now open the [changed sample](/measurements/v1/raman-mismatch.zip).
We changed one embedded count from 2 to 3 and updated the file digests. Integrity
passes. Subset replay shows the first differing product, pixel, saved value
and recomputed value. Checking the original also detects the altered sample.

## Check the arithmetic at one pixel

In the embedded example, select X = 1 and Y = 0. Coordinates start at
zero in the original map. The four channels at 500, 525, 575 and 610 cm⁻¹
contain 2, 12, 22 and 32 counts. Include both ends of each window.

1. Sum the two peak A channels at 525 and 575. Subtract the background
   mean at 500 once per peak channel. The corrected peak is 34 − 2 × 2 = 30.
2. Subtract the background at 575 from the single peak B channel at 610.
   The corrected peak is 32 − 22 = 10.
3. Divide 30 by 10. The ratio is 3 and has no units. A zero denominator
   gives an invalid ratio. Mask 1 means valid and mask 0 means invalid.

The preview shows the last product. The table reads the numerical planes
directly. A gray pixel can represent a valid constant result. Magenta
marks invalid pixels. See [spectral windows](/scientific/spectral-windows/)
for the difference between summing channels and integrating a spectrum.

For a larger map, open **Recipe and selected channels**. Each page lists
up to 16 channel indices, calibrated centers and any native samples at
the current pixel. The verifier offers an example original when its
SHA-256 matches the recorded source. For a local acquisition, select the
file yourself. A matching filename alone cannot establish identity.

## Repeat the calculation with NumPy

Download [verify-raman.py](/measurements/v1/verify-raman.py) and the
embedded ZIP to one directory. With Python 3 and NumPy installed, run
the following command there.

```sh
python3 verify-raman.py raman-embedded.zip
```

```text
Matched 28 values and masks over 2 × 2 pixels and 4 channels.
First ratio 3.0. Only the saved subset was checked.
```

The script also accepts an extracted directory. It checks the file
digests, reads the native samples in Y, X, channel order and recalculates
all seven planes with NumPy. It supports the v1 WDF peak ratio in cm⁻¹.
It does not use PureJsImage, a WDF reader or HDF5. Use the verifier for
the full project and original source checks.

## Move results between a browser and the CLI

Download a ZIP from the Raman map. Keep the original bytes of every
file, including `complete.json`. For the sample below, save the embedded
ZIP and the original WDF next to the [locally installed CLI](/cli/).
The published 0.27.0 package lacks these commands. Use the tarball built
from this branch.

```sh
unzip raman-embedded.zip -d result
npm exec --offline --yes=false -- purejsimage verify --bundle result --mode integrity
npm exec --offline --yes=false -- purejsimage verify --bundle result --mode subset
npm exec --offline --yes=false -- purejsimage verify --bundle result --mode original \
  --reader wdf --input raman.wdf
```

Each command should print JSON with `"verified":true`. For the reverse
trip, choose **Open ZIP or files** and select every file inside one
CLI output directory. You can also drop the files together or use
**Open CLI folder** where supported. To share a subset, include
`--embed-subset` when you run the measurement. Review the saved numbers,
coordinates, calibration, source digests and metadata before sharing.

The browser accepts the lab's uncompressed ZIP format up to 64 MiB,
including headers. A result covers at most 262,144 pixels. The embedded
samples have a separate 16 MiB limit. Original replay reads the identified
source bytes twice, once before and once after the calculation. Each pass
has a default 512 MiB limit and a 4 GiB maximum. Metadata, revalidation and
calculation add more reads. The recorded counts describe logical reads.
They cannot tell you network traffic or process memory.

## Verify an ENVI header and binary

Download the [ENVI source pair](/measurements/v1/envi.zip) and
[window request](/measurements/v1/envi.json). In the directory with
your [locally installed CLI](/cli/), create a result with the selected
native samples.

```sh
unzip envi.zip -d signal
npm exec --offline --yes=false -- purejsimage plan --reader envi \
  --input signal/signal.hdr --request envi.json > envi-job.json
npm exec --offline --yes=false -- purejsimage run --reader envi \
  --input signal/signal.hdr --plan envi-job.json --output envi-result --embed-subset
```

1. Use **Open ZIP or files** to select all the files in `envi-result`.
   The map has 33 valid ratios and two invalid pixels. At (0, 0), the
   corrected peaks are 42 and 9. Their ratio is about 4.67.
2. Choose **Replay subset**. Open **Recipe and selected channels** to see
   the eight contributing wavelengths in nm. At (5, 2) a selected sample
   is −32768, the header's missing value. The ratio mask is 0.
3. Use **Choose ENVI pair** and select `signal.hdr` and `signal.bin`
   together. Where available, **Choose ENVI folder** opens the extracted
   `signal` directory. Original replay checks both source digests.

Keep the header and binary in the same directory. A header named
`signal.hdr` can match `signal`, `signal.raw`, `signal.img`, `signal.dat`
or `signal.bin`. If several match, select just the original pair. If the
calibration or data changed, recover both originals or plan a new run.
The measurement requires an uncompressed ENVI Standard cube, signed or
unsigned 16-bit samples and wavelengths explicitly given in nm. See the
[ENVI reader](/scientific/envi/) for access to raw channels when units are missing.

## If a check stops

| Status | What to do |
| --- | --- |
| Unchecked | Start that check. A pass in another row leaves this check open. |
| Incomplete | Restore the missing file from the same run. For a missing `mask.npy`, recover the mask with the result. Guessing validity from pixel brightness loses information. |
| Failed | Check the first discrepancy. A different source digest means the acquisition bytes changed. If the calibration changed, recover the recorded source or plan a new measurement. |
| Unavailable | Use the original for a reference-only result. If the recorded operation or provider is unavailable, use a matching build. For a multi-file scene, choose its original directory or use the CLI. |
| Unsupported version | Keep the saved result intact and open it with a verifier that understands that schema. |

Expand **Source identity, versions and read costs** to compare the
producer and verifier. A package update alone can leave a v1 result
readable. Replay also checks the calculation, reader, implementation
and any provider pin. The verifier never rewrites an older result.
See [measurement jobs](/scientific/measurements/) for supported readers
and the inputs each job needs.
