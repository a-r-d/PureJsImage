import { writeFile } from 'node:fs/promises'
import { build } from 'esbuild'

const { outputFiles } = await build({
  entryPoints: ['editor.ts'],
  format: 'iife',
  bundle: true,
  platform: 'browser',
  write: false,
})

function numberInput(key: string, label: string, min = 1, max?: number) {
  return `<div class="form-row">
    <label for="node-input-${key}">${label}</label>
    <input type="number" min="${min}"${max ? ` max="${max}"` : ''} step="1" id="node-input-${key}">
  </div>`
}

const outputFields = (png: boolean) => `
  <div class="form-row">
    <label for="node-input-format">Format</label>
    <select id="node-input-format">
      <option value="jpeg">JPEG (white background)</option>
      <option value="webp">WebP</option>
      ${png ? '<option value="png">PNG</option>' : ''}
    </select>
  </div>
  ${numberInput('maxWidth', 'Width (px)')}
  ${numberInput('maxHeight', 'Height (px)')}`

function node(action: string, description: string, controls = '') {
  return `<script type="text/html" data-template-name="purejsimage-${action}">
  <div class="form-row">
    <label for="node-input-name">Name</label>
    <input type="text" id="node-input-name" placeholder="Optional label">
  </div>
  ${controls}
  <h4>Input limits</h4>
  ${numberInput('maxInputBytes', 'Bytes')}
  ${numberInput('maxPixels', 'Pixels')}
  <div class="form-tips">${description}</div>
</script>
<script type="text/html" data-help-name="purejsimage-${action}">
  <p>${description}</p>
  <h3>Inputs</h3>
  <dl class="message-properties">
    <dt>payload <span class="property-type">Buffer</span></dt>
    <dd>One JPEG, PNG or WebP file. Use the file node's single Buffer option.</dd>
  </dl>
  <h3>Outputs</h3>
  <dl class="message-properties">
    <dt>payload <span class="property-type">Buffer</span></dt>
    <dd>${controls ? 'The encoded image. Orientation is applied before resizing. Smaller images stay small.' : 'The original file.'}</dd>
    <dt>image <span class="property-type">object</span></dt>
    <dd>width, height, format, mimeType and bytes for the outgoing payload.</dd>
  </dl>
  <p>Attach a Catch node for errors. The node sends no output on failure.
  Set a new filename before saving a converted image.</p>
</script>`
}

await writeFile(
  'dist/index.html',
  [
    `<script type="text/javascript">\n${outputFiles[0]?.text}</script>`,
    node(
      'metadata',
      'Read the dimensions, type, alpha flag and orientation without checking every pixel.',
    ),
    node(
      'validate',
      'Decode every row. Success adds msg.image.validated and msg.image.averageColor.',
    ),
    node(
      'transform',
      'Fit inside the box, crop around the center or keep the original size. JPEG and WebP quality ranges from 1 to 100. PNG is lossless.',
      `
    <div class="form-row">
      <label for="node-input-fit">Sizing</label>
      <select id="node-input-fit">
        <option value="inside">Fit inside</option>
        <option value="cover">Center crop to fit</option>
        <option value="original">Original size</option>
      </select>
    </div>
    ${outputFields(true)}
    ${numberInput('quality', 'Quality', 1, 100)}`,
    ),
    node(
      'compress',
      'Start at quality 90 and lower it to the minimum if needed. Retry at the fallback width in pixels if smaller. Set it to 0 to keep the first size. Use Catch when no file fits.',
      `
    ${numberInput('maxBytes', 'Output bytes')}
    ${outputFields(false)}
    ${numberInput('minQuality', 'Min quality', 1, 90)}
    ${numberInput('fallbackWidth', 'Fallback px', 0)}`,
    ),
  ].join('\n'),
)
