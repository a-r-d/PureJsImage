import type { EditorRED } from 'node-red'
import { defaults, wholeNumber } from './src/settings.ts'

declare const RED: EditorRED

function numberField(value: number, min = 1, max?: number) {
  return {
    value,
    required: true,
    validate: (text: unknown) => wholeNumber(text ?? value, min, max) !== undefined,
  }
}

function editTransform() {
  const format = document.querySelector<HTMLSelectElement>('#node-input-format')
  const fit = document.querySelector<HTMLSelectElement>('#node-input-fit')
  function update() {
    for (const key of ['quality', 'maxWidth', 'maxHeight'] as const) {
      const input = document.querySelector<HTMLInputElement>(`#node-input-${key}`)
      if (!input) continue
      input.disabled = key === 'quality' ? format?.value === 'png' : fit?.value === 'original'
      if (
        input.disabled &&
        wholeNumber(input.value, 1, key === 'quality' ? 100 : undefined) === undefined
      ) {
        input.value = String(defaults[key])
      }
    }
  }
  format?.addEventListener('change', update)
  fit?.addEventListener('change', update)
  update()
}

for (const [action, label, icon] of [
  ['metadata', 'read image info', 'info-circle'],
  ['validate', 'validate image', 'check-circle'],
  ['transform', 'resize / convert', 'crop'],
  ['compress', 'compress image', 'compress'],
] as const) {
  const output = action === 'compress' || action === 'transform'
  RED.nodes.registerType(`purejsimage-${action}`, {
    category: 'PureJsImage',
    color: '#C7E9C0',
    icon: `font-awesome/fa-${icon}`,
    inputs: 1,
    outputs: 1,
    paletteLabel: label,
    label() {
      return this.name || label
    },
    defaults: {
      name: { value: '' },
      maxInputBytes: numberField(defaults.maxInputBytes),
      maxPixels: numberField(defaults.maxPixels),
      ...(output && {
        maxWidth: numberField(defaults.maxWidth),
        maxHeight: numberField(defaults.maxHeight),
        format: { value: defaults.format, required: true },
      }),
      ...(action === 'transform' && {
        fit: { value: defaults.fit, required: true },
        quality: numberField(defaults.quality, 1, 100),
      }),
      ...(action === 'compress' && {
        maxBytes: numberField(defaults.maxBytes),
        minQuality: numberField(defaults.minQuality, 1, defaults.quality),
        fallbackWidth: numberField(defaults.fallbackWidth, 0),
      }),
    },
    oneditprepare() {
      // Node-RED inserts empty controls for settings absent from an imported flow.
      for (const [key, value] of Object.entries(defaults)) {
        const input = document.querySelector<HTMLInputElement | HTMLSelectElement>(
          `#node-input-${key}`,
        )
        if (input && !input.value) input.value = String(value)
      }
      if (action === 'transform') editTransform()
    },
  })
}
