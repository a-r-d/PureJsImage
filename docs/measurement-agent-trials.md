# First attempts at six scientific tasks

On 19 December 2026 we ran the [six offline tasks](verified-scientific-measurements.md#offline-evaluation-tasks) in 54 fresh agent contexts, one task per context. With identical numerical deliverables, both PureJsImage builds passed 6 of 6 tasks and the Python group passed 5. On tasks that required the full saved job, the reviewed build passed 12 of 12 attempts and the revised builds passed 9 of 12. All three misses involved files saved alongside the results.

These are small trials on fixed inputs. They do not establish that one version, tool or documentation set is better. See the [per-attempt results](measurements/agent-trials.csv) for measured times, byte counts and error categories. The CSV contains no submitted code or answers.

## What passed

All groups had the same six inputs, 128,395 bytes in total. The tasks were a Raman map, a sparse EDS map, a complete EDS map, an uncalibrated EDS map, screened NDVI and a Leica stack. The sparse and uncalibrated maps require different refusals.

| Round | Tools and docs | Required output | Passed | Median seconds | Answer bytes | Setup ms for six folders |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| Pilot | Reviewed | Full | 6/6 | 16.82 | 50,847 | 585 |
| Pilot | Revised | Full | 4/6 | 14.57 | 57,838 | 578 |
| Pilot | Python | Outcome | 3/6 | 14.82 | 1,810 | 415 |
| Paired | Reviewed | Outcome | 6/6 | 17.07 | 7,246 | 601 |
| Paired | Revised | Outcome | 6/6 | 21.12 | 6,088 | 605 |
| Paired | Python | Outcome | 5/6 | 21.33 | 2,804 | 414 |
| Repeat | Reviewed | Full | 6/6 | 17.00 | 50,997 | 565 |
| Repeat | Revised after edits | Full | 5/6 | 13.40 | 52,763 | 590 |
| Repeat | Python | Outcome | 3/6 | 14.04 | 1,729 | 457 |

The paired round used byte-identical task descriptions across the three groups. Its [outcome scorer](https://github.com/PureJsImage/PureJsImage-corpus/blob/6a2fe5a13d86d3928b722f3ff377cf68473ba3ce/oracles/score_measurement_outcome.py) checks every product and validity mask, the precise refusal reason or the calibrated OME-NGFF store. A portable JSON answer uses null for a masked cell. No participant needs PureJsImage metadata to earn an outcome pass.

In the other two rounds, both library groups got identical full tasks. They had to supply a plan, saved subset and a second process's original check, or four files documenting a refusal. A stack had to preserve the writer's report and receipt. The [full scorer](https://github.com/PureJsImage/PureJsImage-corpus/blob/6a2fe5a13d86d3928b722f3ff377cf68473ba3ce/oracles/score_measurement_task.py) checked those requirements. Python still received outcome tasks. Do not compare full and outcome times or output sizes as if the work were identical.

## What went wrong

- Both library groups made all six correct refusal decisions per group across the three rounds. On the revised build, two participants correctly identified missing energy calibration but saved an empty diagnostic file. The CLI reports errors on stderr. An example on the CLI page alone did not prevent the repeat. The [BCF guide](measurement-jobs.md#measure-a-bruker-bcf-map) and `plan --help` now show `> job.json 2> diagnostic.json` together. The help change came after the repeat.
- A revised-build participant added two reports beside `stack.zarr` in the pilot. Both scorers rejected the extra files. A separate check of the submitted store alone matched all 24 chunks, 36 values, labels, colors and coordinates. Its original grade stays failed. The [stack guide](ome-zarr-stack.md) now explains where the report lives. The repeat passed.
- In all three Python Raman answers the final ratio was −2 everywhere, but the underlying peak and background maps put values at the wrong pixels. The independent check caught the error by reading the recorded positions. In two rounds the Python group also refused a usable EDS map and attributed a missing calibration to incomplete pixels. It gave the correct refusal reason in four of six required refusals.
- Every group passed all NDVI tasks. The 7 × 5 selection has 12 valid and 23 masked pixels. No participant received a hint, an intervention or a second attempt.

## Builds and timing

The model was `gpt-6.1-terra` at low reasoning effort. No more specific model revision or token counts were available. Each task started in a new context and a separate directory on one host. Participants were instructed to work offline in that directory only. These were logical boundaries on a shared host. No private input, grading script, earlier answer or repository checkout was staged there. All groups had a shell, Node 26.15.0 and Python 3.12.13 with NumPy 2.5.5, Rasterio 1.5.2, RosettaSciIO 0.16.0 and Zarr 3.4.2. The Python group used those tools without the library. Library groups were instructed to use the installed package. A file-based grade cannot prove which commands were run.

| Template | Git revision | Local tarball SHA-256 | Offline installation |
| --- | --- | --- | ---: |
| Reviewed | [7568de05](https://github.com/PureJsImage/PureJsImage/commit/7568de0516a6aea3c62fe2a7ca95f5566934bad6) | `365187f8c339d0269852849a0439990b2d3d7ca58cfdced7a94fdc669cd80738` | 1,212 ms |
| Revised | [d5899013](https://github.com/PureJsImage/PureJsImage/commit/d5899013d464c08081a3f338cd9bd24c8f3d3f9c) | `8dbd30ad95cc2248139343947b06d38d1ded1e15889ee21d67ce53f157762a10` | 1,195 ms |
| Revised after edits | [c2275fbd](https://github.com/PureJsImage/PureJsImage/commit/c2275fbdc8279a5dfac121001a0620f7a64780ce) | `115cd0b086b7e8181cd45e75849397bc11b4d8e9cfe434eecc64a6d4cfb4ac3e` | 1,165 ms |

All three builds kept the package version 0.27.0. These were local tarballs. The repeat used the tarball built at [3ba290db](https://github.com/PureJsImage/PureJsImage/commit/3ba290dbdefa68779c03f6b76b1ccf1abbed5c62) and the site at c2275fbd. The intervening changes did not affect package files. The revised groups had the ten built Markdown guides and their public index. The repeat also included the ENVI changes, so the two revised builds differ in code and documentation. The reviewed group had the original README, two guides and examples.

The first shell command created `STARTED`. Submission created `SUBMITTED` and ended editing. The 360-second limit applied between those markers. All participants finished within 52 seconds. Tasks ran concurrently with other trials. Use `taskMs` for those wall times and `harnessMs` for the longer interval that also includes operator scheduling and collection. Setup covers copying the prepared template and staging inputs, separate from the single npm installation per template. Python environment setup and compilation time were outside the timer and were not measured.

Task files total 8,620 bytes per full group and 5,915 per outcome group. These figures exclude orchestration instructions and files a participant chose to read. Reported source bytes come from verified job or inspection evidence only. Blank cells indicate unavailable counts. The CSV's `common` column records the additional outcome grade on unchanged files. Both scorers ran again against the frozen first submissions.

## Reproduce a trial

Use Node 26, the [sibling corpus at 6a2fe5a](https://github.com/PureJsImage/PureJsImage-corpus/tree/6a2fe5a13d86d3928b722f3ff377cf68473ba3ce) with its pinned Python environment and a local tarball from the table. To build a template, start from this PR checkout. Pick one of the three revisions. Setup may need dependency downloads.

```sh
rev=d5899013d464c08081a3f338cd9bd24c8f3d3f9c
lab=$(mktemp -d)
mkdir "$lab/build" "$lab/template"
git archive "$rev" | tar -x -C "$lab/build"
(
  cd "$lab/build"
  npm ci --workspaces=false
  npm run build
  npm pack --offline --ignore-scripts --pack-destination "$lab"
)
(
  cd "$lab/template"
  printf '%s\n' '{"private":true,"type":"module"}' > package.json
  npm install --offline --ignore-scripts --no-audit --no-fund --no-package-lock ../purejsimage-0.27.0.tgz
)
git archive "$rev" README.md docs/measurement-jobs.md docs/ome-zarr-stack.md examples/verified-measurements | tar -x -C "$lab/template"
```

Only for the two revised builds add the site materials.

```sh
cp "$lab/build/docs/measurement-workflow.md" "$lab/template/docs/"
(
  cd "$lab/build"
  npm run docs:build
  node --input-type=module - "$lab/template/site" <<'NODE'
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
const site = 'benchmark/.tmp/docs-site'
const target = process.argv[2]
const { measurementGuides } = JSON.parse(readFileSync(join(site, 'docs/index.json'), 'utf8'))
for (const { markdown } of measurementGuides) {
  mkdirSync(dirname(join(target, markdown)), { recursive: true })
  cpSync(join(site, markdown), join(target, markdown))
}
writeFileSync(join(target, 'index.json'), JSON.stringify({ measurementGuides }, null, 2) + '\n')
NODE
)
```

Use a new run directory for each group and one fresh participant per task. For the Python group skip the template steps, set `lab=$(mktemp -d)` and omit the template copy below. Run the harness from this checkout. For a full task omit `--neutral`. For the other five tasks substitute `eds-a`, `eds-b`, `eds-c`, `ndvi` or `stack`.

```sh
task=raman
run="$lab/run"
participant=$(mktemp -d)
cp -R "$lab/template/." "$participant/"
node benchmark/scientific/agent-eval.ts start --run "$run" --task "$task" --neutral
work="$run/$task/1/work"
cp -R "$work/." "$participant/"
```

Give the participant access to its folder, runtime tools and assigned documentation only. The operator keeps the build and evaluation records elsewhere. Begin with `touch STARTED && cat TASK.md` and finish with `touch SUBMITTED`. Copy the submitted input as well as the answer so the scorer can detect edits. The scorer never executes submitted code.

```sh
test -f "$participant/SUBMITTED"
mv "$work/input" "$work/../staged-input"
cp -R "$participant/input" "$work/input"
cp -R "$participant/answer/." "$work/answer/"
node benchmark/scientific/agent-eval.ts finish --run "$run" --task "$task" --interventions 0
node benchmark/scientific/agent-eval.ts report --run "$run"
```

Exit 1 from `finish` records an incorrect first attempt. Exit 2 means the check itself could not complete. Keep scripted checks in separate `--practice` runs. Never give a participant this results page or the scorer.
