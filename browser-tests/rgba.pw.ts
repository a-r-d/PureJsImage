import { expect, test } from '@playwright/test'
import { build } from 'esbuild'

declare const rgbaApi: typeof import('../src/rgba.ts')

test('the standalone RGBA helpers edit straight-alpha bytes in a browser', async ({ page }) => {
  const bundle = await build({
    entryPoints: ['src/rgba.ts'],
    bundle: true,
    platform: 'browser',
    format: 'iife',
    globalName: 'rgbaApi',
    write: false,
  })
  const code = bundle.outputFiles[0]?.text
  if (!code) throw new Error('Missing RGBA bundle')
  await page.addScriptTag({ content: code })
  const result = await page.evaluate(() => {
    const data = Uint8Array.of(1, 2, 3, 255, 4, 5, 6, 255)
    const pixels = {
      width: 2,
      height: 1,
      stride: 8,
      format: 'rgba8',
      alpha: 'straight',
      data,
    } as const
    const before = rgbaApi.hasAlpha(pixels)
    rgbaApi.setPixelColor(pixels, rgbaApi.rgbaToInt(254, 13, 0, 128), 0.5, 0)
    const color = rgbaApi.getPixelColor(pixels, 10, 1)
    const avatar = rgbaApi.circle({ ...pixels, data: data.slice() }, { x: 0, y: 0, radius: 1.5 })
    rgbaApi.mask(avatar, {
      width: 2,
      height: 1,
      stride: 2,
      format: 'gray8',
      alpha: 'none',
      data: Uint8Array.of(255, 128),
    })
    const badge = {
      ...pixels,
      width: 4,
      height: 4,
      stride: 16,
      data: new Uint8Array(64).fill(255),
    }
    rgbaApi.roundCorners(badge, { radius: { topLeft: 2 } })
    rgbaApi.mask(
      badge,
      { ...pixels, data: Uint8Array.of(255, 255, 255, 0, 159, 55, 70, 255) },
      { channel: 'luminance', x: -1 },
    )
    return {
      before,
      after: rgbaApi.hasAlpha(pixels),
      bytes: Array.from(data),
      color,
      channels: rgbaApi.intToRGBA(color),
      avatar: Array.from(avatar.data),
      corners: [badge.data[3], badge.data[7], badge.data[15], badge.data[63]],
    }
  })
  expect(result).toEqual({
    before: false,
    after: true,
    bytes: [1, 2, 3, 255, 254, 13, 0, 128],
    color: 0xfe0d0080,
    channels: { r: 254, g: 13, b: 0, a: 128 },
    avatar: [1, 2, 3, 255, 254, 13, 0, 32],
    corners: [35, 234, 255, 255],
  })
})
