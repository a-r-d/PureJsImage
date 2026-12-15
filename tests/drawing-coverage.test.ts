import { expect, it } from 'vitest'
import { dropShadow, path, rectangle } from '../src/drawing.ts'
import { createImageLibrary } from '../src/index.ts'
import { getPixelColor, layers } from '../src/rgba.ts'

const canvas = createImageLibrary([]).create({ width: 5, height: 5 })

it('rounds the total coverage of disjoint path segments once per pixel', async () => {
  const shape = path('M0 0H.25V1H0Z M.75 0H1V1H.75Z', '#ff000005')
  const result = await canvas.composite(shape).toRaw()
  expect(getPixelColor(result, 0, 0)).toBe(0xff000003)
  expect(getPixelColor(result, 0, 1)).toBe(0)
})

it('casts horizontal shadows from the accumulated layers without affecting later rows', async () => {
  const mark = rectangle({ x: 0, y: 1, width: 1, height: 1 }, 'red')
  const shadow = dropShadow({ radius: 0, dx: 1, dy: 0, color: 'blue' })
  const stacked = await canvas.composite(layers([{ input: mark }, { input: shadow }])).toRaw()
  expect(getPixelColor(stacked, 1, 1)).toBe(0x0000ffff)
  expect(stacked).toEqual(await canvas.composite(mark).composite(shadow).toRaw())
})
