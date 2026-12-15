import { readFile } from 'node:fs/promises'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { MemorySource } from '../src/source.ts'
import { syntheticPhotoPng } from './helpers/animated-fixtures.ts'
import { decode, reusedSource } from './helpers/codec-reuse.ts'
import { paletteRows } from './helpers/indexed-png.ts'

const photo = () => sharp(syntheticPhotoPng(64, 32))

it.each([
  ['ico', '24-bit mask', () => readFile('benchmark/corpus/files/ico-dib24-mask-96.ico')],
  ['ico', '32-bit alpha', () => readFile('benchmark/corpus/files/ico-dib32-alpha-128.ico')],
  ['ico', 'multiple entries', () => readFile('benchmark/corpus/files/ico-mixed-16-32-256.ico')],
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
  const expected = await decode(format, new MemorySource(bytes))
  expect(await decode(format, reusedSource(bytes, Buffer.alloc(bytes.length)))).toEqual(expected)
})
