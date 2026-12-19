import type { MeasurementVerification } from '../../../../src/analysis/measurements/index.ts'
import type { BundleView, VerificationMode } from './verifier-types.ts'

export function element(id: string) {
  const item = document.getElementById(`mv-${id}`)
  if (!item) throw new Error('Missing measurement verifier control.')
  return item
}

export function input(id: string) {
  const field = element(id)
  if (!(field instanceof HTMLInputElement)) throw new Error('Missing measurement input.')
  return field
}

export function button(id: string) {
  const field = element(id)
  if (!(field instanceof HTMLButtonElement)) throw new Error('Missing measurement action.')
  return field
}

export function status(mode: VerificationMode, label: string) {
  const node = element(mode)
  node.textContent = label
  const problem = label === 'Failed' || label === 'Incomplete' || label === 'Unsupported version'
  node.dataset.state = label === 'Verified' ? 'verified' : problem ? 'error' : ''
}

export function message(label: string, error = false) {
  element('message').textContent = label
  element('message').dataset.state = error ? 'error' : ''
}

export function verification(report: MeasurementVerification) {
  const { mode, verified, firstDifference: diff } = report
  status(mode, verified ? 'Verified' : 'Failed')
  if (verified) {
    const detail = {
      integrity: 'The bundle matches its manifest and project.',
      subset: 'Recalculated all products and masks from the saved samples. All match.',
      original: 'Original content, project, values, masks and any embedded samples match.',
    }
    message(detail[mode])
  } else if (diff) {
    const item = diff.product ?? `channel ${diff.channel}`
    const field = diff.product ? `${names.get(item) ?? item} ${diff.field}` : 'native sample'
    message(
      `First difference at (${diff.x}, ${diff.y}) in ${item} (${field}). Saved ${diff.saved}, recomputed ${diff.recomputed}.`,
      true,
    )
  } else message('The measurement does not match.', true)
}

function facts(target: string, pairs: readonly (readonly [string, string])[]) {
  const list = document.createElement('dl')
  for (const [k, v] of pairs) {
    const term = document.createElement('dt')
    term.textContent = k
    const detail = document.createElement('dd')
    detail.textContent = v
    list.append(term, detail)
  }
  element(target).replaceChildren(list)
}

const names = new Map([
  ['sumA', 'A sum'],
  ['meanA', 'A background'],
  ['sumB', 'B sum'],
  ['meanB', 'B background'],
  ['netA', 'A corrected'],
  ['netB', 'B corrected'],
  ['ratio', 'Ratio'],
  ['ndvi', 'NDVI'],
  ['metadata', 'Acquisition'],
  ['identityBefore', 'Identity before'],
  ['revalidation', 'Revalidation'],
  ['execution', 'Calculation'],
  ['identityAfter', 'Identity after'],
])

const number = (value: number) => value.toLocaleString('en-US')

function provenance(view: BundleView) {
  const { producer, verifier } = view.integrity
  const { files, reads, kernelBytes, reader, summary, selection } = view
  const size = files.reduce((total, file) => total + file.size, 0)
  element('files-label').textContent =
    `File manifest · ${files.length} files · ${number(size)} bytes`
  facts(
    'manifest',
    files.map(({ name, size, digest }) => [
      name,
      `${number(size)} bytes · ${digest ? `SHA-256 ${digest}` : 'Completion record'}`,
    ]),
  )
  facts('provenance', [
    ['Artifact', `${view.profile} v${summary.schemaVersion}`],
    ['Saved by', `PureJsImage ${producer.packageVersion} · ${producer.buildFingerprint}`],
    ['Verifier', `PureJsImage ${verifier.packageVersion} · ${verifier.buildFingerprint}`],
    [
      'Provider',
      `${producer.providerId} v${producer.providerVersion} · implementation ${producer.implementationVersion}`,
    ],
    ['Reader', `${reader.id} ${reader.version}`],
    ['Invocation', `SHA-256 ${summary.hashes.invocation}`],
    ...view.resources.map(
      ({ id, size, digest }) =>
        [`Source · ${id}`, `${number(size)} bytes · SHA-256 ${digest}`] as const,
    ),
  ])
  const body = element('reads')
  body.replaceChildren()
  for (const row of reads) {
    const tr = document.createElement('tr')
    tr.insertCell().textContent = names.get(row.phase) ?? row.phase
    tr.insertCell().textContent = number(row.reads)
    tr.insertCell().textContent = number(row.bytes)
    body.append(tr)
  }
  const logical = reads.reduce((total, step) => total + step.bytes, 0)
  element('cost').textContent =
    `Recorded run · ${number(logical)} logical source bytes, including both identity passes. The numerical kernel used ${number(kernelBytes)} managed bytes at peak. Network transfer and process memory are unknown.`
  if (selection.kind === 'spectral') {
    const unit = selection.axis.unit ?? ''
    facts(
      'recipe',
      selection.outputs.flatMap((out): [string, string][] => {
        if (out.kind !== 'window') return []
        return [
          [
            names.get(out.name) ?? out.name,
            `${out.reduction} · ${out.from} to ${out.to} ${unit} inclusive · ${out.indices.length} channel${out.indices.length === 1 ? '' : 's'}`,
          ],
        ]
      }),
    )
  } else {
    facts(
      'recipe',
      selection.bands.map((band) => [
        band.id,
        `Reflectance = counts × ${band.scale} + (${band.offset}). Zero counts are invalid.`,
      ]),
    )
    element('centers').textContent = selection.quality
      ? `Excluded SCL classes on the 20 m grid · ${selection.quality.excluded.join(', ')}.`
      : 'No scene classification mask.'
  }
}

export const channelPageSize = 16

export function showChannels(view: BundleView, start: number) {
  const { selection, pixel } = view
  if (selection.kind !== 'spectral') return
  const end = Math.min(start + channelPageSize, selection.centers.length)
  const units = selection.axis.unit ?? 'uncalibrated'
  const at = pixel.samples.length
    ? `${selection.sampleUnit ?? `${selection.sampleType} samples`} at (${pixel.x}, ${pixel.y})`
    : 'samples omitted'
  element('centers').textContent =
    `Channels ${start + 1} to ${end} of ${selection.centers.length} · centers in ${units} · ${at}. Overlapping windows share samples.`
  element('channels').hidden = false
  element('navigation').hidden = selection.centers.length <= channelPageSize
  button('previous').disabled = !start
  button('next').disabled = end === selection.centers.length
  const table = element('native')
  table.replaceChildren()
  for (let i = start; i < end; i++) {
    const row = document.createElement('tr')
    row.insertCell().textContent = String(selection.selectedIndices[i])
    row.insertCell().textContent = String(selection.centers[i])
    const raw = pixel.samples[i]
    const sample = row.insertCell()
    const missing =
      raw !== undefined && (!Number.isFinite(raw) || selection.missingSamples.includes(raw))
    sample.textContent = missing ? `${raw} (missing)` : String(raw ?? 'Omitted')
    sample.toggleAttribute('data-invalid', missing)
    table.append(row)
  }
}

export function showPixel(view: BundleView, start = 0) {
  const { selection, summary, pixel } = view
  const { x, y, values, samples } = pixel
  const { roi } = summary
  input('x').value = String(x)
  input('y').value = String(y)
  const pin = element('pin')
  pin.style.left = `${(100 * (x - roi.x + 0.5)) / roi.width}%`
  pin.style.top = `${(100 * (y - roi.y + 0.5)) / roi.height}%`
  const selected = (y - roi.y) * roi.width + x - roi.x
  for (const [i, cell] of Array.from(element('labels').children).entries())
    cell.toggleAttribute('data-current', i === selected)
  const products = element('products')
  products.replaceChildren()
  for (const [i, product] of summary.products.entries()) {
    const value = values[i]
    const row = document.createElement('tr')
    row.insertCell().textContent = names.get(product.name) ?? product.name
    row.insertCell().textContent = value == null ? 'Invalid' : String(value)
    const mask = row.insertCell()
    mask.textContent = value == null ? '0' : '1'
    mask.toggleAttribute('data-invalid', value == null)
    products.append(row)
  }
  element('point-label').textContent = `Recorded calculation at (${x}, ${y})`
  const unit =
    selection.kind === 'spectral' ? (selection.sampleUnit ?? 'samples') : 'digital numbers'
  const count = samples.length
  const more = count > 4 ? ` … See Recipe and selected channels for all ${count} samples.` : ''
  const sceneClass = pixel.sceneClass === undefined ? '' : ` · SCL ${pixel.sceneClass}`
  element('samples').textContent = count
    ? `Embedded ${unit} · ${samples.slice(0, 4).join(', ')}${more}${sceneClass}`
    : 'The bundle contains no native samples. Check the original to repeat this calculation.'
  if (selection.kind === 'spectral') {
    showChannels(view, start)
    const value = (name: string) =>
      values[summary.products.findIndex((product) => product.name === name)] ?? 'invalid'
    const steps = []
    for (const out of selection.outputs) {
      if (out.kind === 'correction') {
        const mean = value(out.background)
        const background = typeof mean === 'number' && mean < 0 ? `(${mean})` : mean
        steps.push(
          value(out.name) === 'invalid'
            ? `${names.get(out.name)} is invalid because a window contains a missing or nonfinite sample.`
            : `${names.get(out.name)} = ${value(out.peak)} − ${out.peakChannels} × ${background} = ${value(out.name)}`,
        )
      }
      if (out.kind === 'ratio') {
        const d = value(out.denominator)
        steps.push(
          d === 0
            ? 'The ratio is invalid because corrected B is zero.'
            : value(out.name) === 'invalid'
              ? 'The ratio requires two valid corrected peaks.'
              : `Ratio = ${value(out.numerator)} ÷ ${d} = ${value(out.name)}`,
        )
      }
    }
    element('math').textContent = steps.join('\n')
  } else {
    element('math').textContent =
      `NDVI = (B08 − B04) ÷ (B08 + B04) = ${values[0] ?? 'invalid'}. Use calibrated reflectance. The mask excludes missing data, near-zero sums${selection.quality ? ' and the selected scene classes' : ''}.`
  }
}

export function showResult(view: BundleView, url: string) {
  const { summary, integrity, selection } = view
  const { roi } = summary
  const product = summary.products.at(-1)
  if (!product) throw new Error('Expected a saved product.')
  element('result').hidden = false
  element('evidence').hidden = false
  const name = names.get(product.name) ?? product.name
  element('result-name').textContent =
    `${name} · ${number(product.valid)} valid · ${number(product.invalid)} invalid`
  element('roi').textContent = `ROI ${roi.width} × ${roi.height} from (${roi.x}, ${roi.y})`
  element('map').style.maxWidth = `${Math.max(44, (240 * roi.width) / roi.height)}px`
  const labels = element('labels')
  labels.style.gridTemplateColumns = view.labels.length
    ? `repeat(${roi.width}, minmax(0, 1fr))`
    : ''
  labels.replaceChildren()
  element('pin').hidden = view.labels.length > 0
  for (const [i, value] of view.labels.entries()) {
    const cell = document.createElement('span')
    const x = roi.x + (i % roi.width)
    const y = roi.y + Math.floor(i / roi.width)
    const valueText = value === null ? 'Invalid' : String(Number(value.toPrecision(4)))
    const label = document.createElement('small')
    label.textContent = `(${x}, ${y})`
    cell.append(valueText, label)
    labels.append(cell)
  }
  const image = element('image')
  if (image instanceof HTMLImageElement) {
    image.alt = `${name} preview of the saved rectangle. Invalid pixels are magenta.`
    image.src = url
  }
  const range =
    product.minimum === null
      ? 'No valid pixels'
      : product.minimum === product.maximum
        ? `Constant ${product.minimum} (gray)`
        : `Black ${product.minimum} · white ${product.maximum}`
  element('scale').textContent =
    `${range}. Magenta marks invalid pixels. Select a point or edit X and Y.`
  const units =
    selection.kind === 'spectral'
      ? `Peak values in ${selection.sampleUnit ?? 'native units'}. The ratio is unitless.`
      : 'NDVI is unitless.'
  const missing =
    selection.kind === 'spectral' && selection.missingSamples.length
      ? ` Missing sample value · ${selection.missingSamples.join(', ')}.`
      : ''
  element('mask-note').textContent = `${units}${missing} Mask 1 means valid. Mask 0 means invalid.`
  input('x').min = String(roi.x)
  input('x').max = String(roi.x + roi.width - 1)
  input('y').min = String(roi.y)
  input('y').max = String(roi.y + roi.height - 1)
  const { replay } = integrity
  const disabled = replay.reason ?? 'This verifier cannot replay the recorded operation.'
  if (replay.subset !== 'available') {
    status('subset', 'Unavailable')
    element('subset-hint').textContent =
      replay.subset === 'missing-samples' ? 'No samples saved. Use the original source.' : disabled
  }
  const envi = view.reader.id === 'purejsimage/envi'
  if (replay.original === 'incompatible') {
    status('original', 'Unavailable')
    element('original-hint').textContent = disabled
  } else {
    const bytes = view.resources.reduce((n, file) => n + file.size, 0)
    const prompt = envi
      ? 'Select the .hdr and its matching binary together.'
      : 'Match the source and repeat the measurement.'
    element('original-hint').textContent =
      `${prompt} The identity checks before and after the calculation read ${number(2 * bytes)} logical bytes in total.`
  }
  const folder = selection.kind === 'ndvi'
  input('original-input').toggleAttribute('webkitdirectory', folder)
  input('original-input').multiple = folder || envi
  button('original-open').textContent = folder
    ? 'Choose original SAFE folder'
    : envi
      ? 'Choose ENVI pair'
      : 'Choose original'
  provenance(view)
  showPixel(view)
}
