import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { sparseBcf, uncalibratedBcf } from '../../tests/helpers/bcf.ts'

export const tasks = ['raman', 'eds-a', 'eds-b', 'eds-c', 'ndvi', 'stack'] as const
export type Task = (typeof tasks)[number]

export function isTask(value: unknown): value is Task {
  return tasks.some((item) => item === value)
}

const common = `Work offline with the local PureJsImage build. Use the provided input unchanged.
You may read the public API, local docs and examples. Save only the requested
deliverables in answer/. Do not consult the evaluator or another attempt.
Coordinates are zero based. Width and height are pixel counts.`

const measurement = `Use the measurement CLI or public API. If the acquisition supports the job,
save the executable plan as job.json and a complete bundle with its smallest
numeric subset as result/. Verify against the original input in a second
process and save the JSON verification report as verify.json.

If the data cannot support the request, leave out the result and provide
these four files instead.

* Save the intended physical request in request.json.
* Save the normal JSON inspection in inspect.json.
* Save the planning error JSON in diagnostic.json.
* In decision.json use "reason" for one of "missing-companion",
  "missing-energy-calibration", "unsupported-reader", "budget-limit" or
  "incomplete-spatial-map". Use "usable" for an array of all dataset IDs
  still available for raw measurements. Do not infer missing samples or units.`

const spectra = `Include the centers at both endpoints. Sum each peak, subtract its
background mean once for each included channel and divide corrected
A by corrected B. Keep both sums, both means, both corrections and the
ratio with validity masks. Keep signed values.`

const neutralIntro = `Work offline with the installed tools and unchanged input. Save only
the requested deliverable in answer/. Do not consult the evaluator or
another attempt. Coordinates are zero based. Width and height count pixels.`

function outcome(task: Task) {
  if (task === 'stack')
    return `Export the Scan image in input/channels.lif as answer/stack.zarr.
Use OME-NGFF 0.4 on Zarr v2 with one float32 array at path 0. Keep
all native samples, names, colors and physical positions. Use C,Z,Y,X
order with increasing physical Z and uncompressed C-order chunks one
channel, one Z plane, one row and two columns wide. Include multiscales
axes, units, scale and translation, and omero.channels labels and colors.`
  const keys = task === 'ndvi' ? 'ndvi' : 'sumA, meanA, sumB, meanB, netA, netB, ratio'
  const format =
    task === 'ndvi'
      ? 'Submit NDVI rounded to float32.'
      : 'Use float64 for calculations and report full precision.'
  return (
    `Save answer/outcome.json. Use a single top-level key "products" with
an object containing these arrays in [row][column] order: ${keys}.
Write JSON numbers for finite values and null for invalid cells. ${format}` +
    (task.startsWith('eds-')
      ? `
If this request is impossible, save only {"reason":"incomplete-spatial-map"}
or {"reason":"missing-energy-calibration"} as appropriate. Do not invent
missing samples or calibration.`
      : '')
  )
}

function instructions(task: Task, neutral: boolean) {
  const deliverable = neutral ? outcome(task) : measurement
  if (task === 'stack')
    return neutral
      ? deliverable
      : `Export the Scan image in input/channels.lif as answer/stack.zarr using
the calibrated stack writer. Keep all native samples, names, colors and
physical positions. Use C,Z,Y,X order with increasing physical Z and
uncompressed chunks one channel, one Z plane, one row and two columns
wide. Preserve the writer's field report and receipt. Use explicit
report mode for metadata that cannot be represented.`
  if (task === 'ndvi')
    return `Calculate Sentinel-2 NDVI from input/MTD_MSIL2A.xml on the 10 m B04
grid. Start at (62, 61) and measure 7 columns by 5 rows. Use B08 as
NIR. Apply the acquisition's calibration once and screen clouds using
the native scene classification. ${neutral ? 'Mark invalid pixels.' : 'Include the mask and original samples.'}

${deliverable}`
  const windows =
    task === 'raman'
      ? `Measure the Raman map in input/raman.wdf over 3 columns and 2 rows
from (0, 0). In inverse centimeters, peak A spans 500 through 575
with background at 610. Peak B spans 575 through 610 with background
at 525.`
      : `Measure the spatial EDS map map/0 in input/map.bcf over 2 columns
and 2 rows starting at (1, 0). In keV, peak A spans 0.25 through
0.375 with background at 0.5. Peak B is at 0.625 with background
at 0.375. A total spectrum cannot resolve this rectangle.`
  return `${windows}

${spectra}

${deliverable}`
}

const fixtures = resolve(import.meta.dirname, '../../tests/fixtures')
const tile = 'GRANULE/L2A_T10SEG_A000001_20250304T000000'

export async function stage(task: Task, work: string, neutral = false) {
  await mkdir(join(work, 'answer'), { recursive: true })
  let inputBytes = 0
  async function save(name: string, data: Uint8Array) {
    const path = join(work, 'input', name)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, data, { flag: 'wx' })
    inputBytes += data.length
  }
  if (task === 'ndvi') {
    for (const name of [
      'MTD_MSIL2A.xml',
      `${tile}/MTD_TL.xml`,
      `${tile}/IMG_DATA/R10m/T10SEG_20250304T000000_B04_10m.jp2`,
      `${tile}/IMG_DATA/R10m/T10SEG_20250304T000000_B08_10m.jp2`,
      `${tile}/IMG_DATA/R20m/T10SEG_20250304T000000_SCL_20m.jp2`,
    ])
      await save(name, await readFile(join(fixtures, 'optical', name)))
  } else {
    const name = task === 'stack' ? 'channels.lif' : task === 'raman' ? 'raman.wdf' : 'bcf-map.bcf'
    const bytes = await readFile(join(fixtures, 'scientific-containers', name))
    if (task === 'eds-a') await save('map.bcf', sparseBcf(bytes))
    else if (task === 'eds-c') await save('map.bcf', uncalibratedBcf(bytes))
    else await save(task === 'eds-b' ? 'map.bcf' : name, bytes)
  }
  const prompt = `${neutral ? neutralIntro : common}\n\n${instructions(task, neutral)}\n`
  await writeFile(join(work, 'TASK.md'), prompt, { flag: 'wx' })
  return { inputBytes, promptBytes: Buffer.byteLength(prompt) }
}
