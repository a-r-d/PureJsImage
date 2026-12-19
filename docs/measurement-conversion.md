# Convert a Leica LIF stack to OME-Zarr

## Quick Answer

Use the [conversion lab](/scientific/ome-zarr-writing/#conversion-lab) to inspect a calibrated LIF, check the metadata changes and write a single multichannel image. This writer is in the development build. The published 0.27.0 package does not include it.

The [synthetic Leica sample](/measurements/v1/channels.lif) has 36 float32 samples. The lab uses the same reader and writer for this example and your local LIF. All processing stays in your browser.

## Try the example

1. Select channel C and source Z plane 1 in dataset `Scan`. The last two pixels of the second row are **111.25 and 112.25 V**.
2. Open **Metadata decisions**. Strict mode declines this example because the standard fields cannot carry all its annotations. **Report mode** keeps calibration evidence and channel units in `purejsimage.json` and omits reader-specific metadata. Keep the LIF and review the sidecar before sharing.
3. Choose **Report mode**. Keep the default 2 × 3 tile. Select **Pause after one chunk** to interrupt the writer after a real write.
4. Select **Resume conversion**. The writer checks the selected stack and the existing output again. All six chunks should verify. The lab reopens the group and compares all 36 values.
5. Select **Download ZIP**. Extract the archive into an empty directory and include hidden files. The root contains `.zgroup`, `.zattrs`, `purejsimage.json` and the array directory `0`.

Output Z plane 0 corresponds to source plane 1 at −2 µm. Output plane 1 corresponds to source plane 0 at 2 µm. The writer reverses the samples to give the output a positive 4 µm step. X and Y start at 2 µm with steps of 0.5 and 1 µm.

## Reopen with Python

Run this from the directory containing the example download. The independent check uses NumPy and Zarr Python. It checks both the physical transform and the pixel values, including the channel order.

```sh
python -m pip install 'numpy==2.5.5' 'zarr==3.4.2'
```

```python
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile
import numpy as np
import zarr

with TemporaryDirectory() as folder:
    with ZipFile("scan.zarr.zip") as archive:
        archive.extractall(folder)
    group = zarr.open_group(Path(folder), mode="r")
    image = group["0"]
    assert image.shape == (3, 2, 2, 3)
    spec = group.attrs["multiscales"][0]
    assert [a["name"] for a in spec["axes"]] == ["c", "z", "y", "x"]
    scale, shift = spec["datasets"][0]["coordinateTransformations"]
    assert scale["scale"] == [1, 4, 1, 0.5]
    assert shift["translation"] == [0, -2, 2, 2]
    c, z, y, x = np.indices(image.shape)
    expected = np.array([-0.5, 0.125, 0.25])[c] + 100 * (1 - z) + 10 * y + x
    np.testing.assert_array_equal(image[:], expected.astype("float32"))
    print(image[2, 0, 1, 1:])
```

Expect `[111.25 112.25]`. These constants describe the example only. For your own file compare the source coordinates and samples at the corresponding positions.

## Supported stacks

The [OME-Zarr viewer](/ome-zarr/) reads a wider range of inputs. The opt-in writer produces one NGFF 0.4 image on Zarr v2, in channel, Z, Y, X order. It writes uncompressed C-order tiles with X varying fastest.

| Field | Conversion rule |
| --- | --- |
| Samples | One scalar or intensity per position. The writer accepts uint8, uint16, int16 and float32. Multibyte values use big-endian storage. |
| Channels | 2 to 1,024 channels. Keep order, labels and 24-bit RGB colors. Missing labels use the index. Missing colors default to white. Report mode records out-of-range colors in the sidecar and displays white. |
| Geometry | One regular calibrated X, Y, Z grid in nm, µm, mm, cm, m or Å. X and Y increase. Z may decrease. Strict mode refuses a reversal that changes a position through rounding. Report mode shows the largest difference. |
| Missing values | Native samples stay unchanged. A supplied missing-value marker goes in the sidecar. Padding uses zero and carries no mask information. |
| Unsupported inputs | Extra axes such as time, irregular or uncalibrated grids, label images, pyramids and separate spatial references. Report mode cannot override these refusals. |

## Cost and recovery

The lab previews at most the upper-left 240 × 160 pixels. Channel and plane choices affect the preview. Conversion always includes the whole selected dataset. A new conversion reads the selected samples twice, then checks every stored chunk. Changing the example tile width to 2 gives 12 chunks with 48 bytes of edge padding. The completed byte count includes metadata. For larger stacks the extra comparison after reopening covers the selected preview.

ZIP output allows 12 MiB of padded chunks in a 16 MiB memory destination. The download needs additional memory. Where a directory picker is available, choose an empty folder for up to 512 MiB of chunks. Keep exclusive access. The lab allows 4,090 chunks with tile edges from 1 to 1,024 samples. Increase the tile size if the chunk count is too high.

Only this tab can resume its checkpoint. Reloading loses the checkpoint. A changed stack, calibration or plan stops the resume. A folder export can leave partial files if interrupted. Use a new, empty folder to restart.

## Repeat the export in code

Use the [browser example](/measurements/v1/memory-zarr.ts) for a small file. For larger stacks or durable checkpoints, use the [Node.js example](/measurements/v1/export-stack.ts). Both need the development build. The [writer guide](https://github.com/PureJsImage/PureJsImage/blob/codex/verified-scientific-measurements/docs/ome-zarr-stack.md#write-from-an-open-dataset) covers `preflightOmeZarrStack(descriptor, options)`, `writeOmeZarrStack(dataset, sink, options)` and how to resume a directory export.
