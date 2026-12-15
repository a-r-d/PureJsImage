import { invalidInput, unsupportedOperation } from '../errors.ts'
import type { ImageLimits } from '../limits.ts'
import { prepareText, type TextFont } from '../pipeline.ts'
import { composite, createSvgWorkBudget, type SvgClip } from './raster.ts'

interface SvgLabel {
  readonly font: TextFont
  readonly x: number
  readonly y: number
  readonly size: number
  readonly value: string
  readonly color: readonly [number, number, number, number]
}

/** SVG x and y place the start of the text on its alphabetic baseline. */
export function paintSvgLabel(
  target: Uint8Array,
  width: number,
  height: number,
  limits: ImageLimits,
  { font, x, y, size, value, color }: SvgLabel,
  budget = createSvgWorkBudget(),
  clip?: SvgClip,
): void {
  if (typeof font?.[prepareText] !== 'function') throw invalidInput('Expected a loaded font')
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw invalidInput('Invalid SVG text position')
  const label = font[prepareText](
    value,
    { font, size },
    {
      x,
      y,
      budget,
      paint(left, top, w, h, mask) {
        budget.spend(w * h)
        composite(target, width, { left, top, width: w, height: h }, mask, color, undefined, clip)
      },
    },
  )
  if (label.render(width, height, limits, 'rgba8'))
    throw unsupportedOperation('This font provider does not support SVG baselines')
}
