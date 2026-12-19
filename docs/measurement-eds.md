# EDS maps and spectra from Bruker BCF files

## Quick Answer

Choose a pixel to see its X-ray counts. The [complete BCF example](/measurements/v1/bcf-map.bcf) starts at (0, 0) with corrected peaks of 6 and 10 counts. Their ratio is **0.6**. Local files stay in your browser.

## Recalculate the example

Open **Channel values**. The pixel has counts 7, 1, 10 and 0 at 0.25, 0.375, 0.5 and 0.625 keV. The [EDS request](/measurements/v1/eds.json) uses the first and third channels as peaks. It uses the second and fourth channels for the two background means. Each peak spans one channel. Subtract to obtain 7 − 1 = 6 and 10 − 0 = 10.

A negative corrected peak is possible. A zero denominator produces an invalid mask entry. A window alone cannot identify an element. Check calibration, interferences, background choice and spectral resolution before interpreting a map.

## Try two refusals

1. Choose [Partial map](/measurements/v1/partial.bcf). The last row lacks a pixel. The reader exposes the recorded image and `SpectrumData0`, but the spatial job stops. A stored aggregate spectrum has no pixel locations. Get the complete acquisition before retrying.
2. Choose [Missing calibration](/measurements/v1/raw.bcf). The map contains count data without the energy offset and step. Inspect the raw channel indices. A keV measurement requires calibrated data.
3. Choose **Complete EDS map** to recover. This synthetic acquisition has 70,261 spatial events and 70,261 stored aggregate counts. Those totals can differ on other inputs. The measurement uses the map at `map/0`.

## Run from the terminal

Download the complete example and request above into a directory with the [development CLI](/cli/). Leave the names unchanged. Use a new output directory.

```sh
npm exec --offline --yes=false -- purejsimage inspect --reader bcf --input bcf-map.bcf
npm exec --offline --yes=false -- purejsimage plan --reader bcf --input bcf-map.bcf --request eds.json > job.json
npm exec --offline --yes=false -- purejsimage run --reader bcf --input bcf-map.bcf --plan job.json --output eds-result --embed-subset
npm exec --offline --yes=false -- purejsimage verify --bundle eds-result --mode subset
```

Check for six valid ratios between −0.075 and 0.6, then `verified: true`. The [verifier](/scientific/reproducibility/) accepts the resulting directory or a ZIP from this workbench. For your own BCF, copy it as `input.bcf` before using the command shown after **Run and verify**.

## Read and memory limits

`openMeasurementPreview({ kind: 'bcf', source })` opens and indexes the packed map once. The [BCF reader](/scientific-formats/#purejsimage-bcf) loads whole members. A small crop can therefore have zero additional numerical source reads after an expensive open. Keep the source unchanged during preview. Only a full [measurement](/scientific/measurements/) checks the source twice.

The browser allows 16 MiB of metadata reads per pass, 512 MiB for each identity pass, 262,144 output pixels, 4,096 selected channels and 16 MiB of optional samples. Try a smaller region for output limits. A smaller region cannot reduce the file's identity cost. Use [explicit CLI budgets](/cli/) to handle larger supported inputs. [Window arithmetic](/scientific/spectral-windows/) explains inclusive bounds and masks.
