import sharp from 'sharp'
import { expect, it } from 'vitest'
import { syntheticPhotoPng } from './helpers/animated-fixtures.ts'
import { decode } from './helpers/codec-reuse.ts'
import { paletteRows } from './helpers/indexed-png.ts'

const photo = () => sharp(syntheticPhotoPng(64, 32))

it.each([
  ['png', 'indexed', () => paletteRows(13, 3, 3, true)],
  ['png', 'tagged', () => photo().withIccProfile('srgb').png().toBuffer()],
  ['jpeg', 'baseline', () => photo().jpeg({ quality: 95 }).toBuffer()],
  [
    'jpeg',
    'tagged progressive',
    () => photo().withIccProfile('srgb').jpeg({ progressive: true }).toBuffer(),
  ],
] as const)('decodes %s (%s) when the source reuses a Node Buffer', async (format, _, fixture) => {
  const bytes = await fixture()
  const expected = await decode(format, bytes)
  expect(await decode(format, bytes, Buffer.alloc(bytes.length))).toEqual(expected)
})
