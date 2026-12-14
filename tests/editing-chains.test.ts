import { expect, it } from 'vitest'
import { rectangle } from '../src/drawing.ts'
import { adjust, invert } from '../src/filters.ts'
import { border } from '../src/geometry.ts'
import { createImageLibrary } from '../src/index.ts'

const lib = createImageLibrary([])
type Photo = ReturnType<typeof lib.fromRaw>
type Edit = (photo: Photo) => Photo

// The case number alone reproduces the input and every operation.
async function checkChain(seed: number) {
  let state = Math.imul(seed, 0x9e3779b1)
  const random = (bound: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return Math.floor((state / 2 ** 32) * bound)
  }
  function pick<const T extends string | number>(first: T, ...others: T[]): T {
    return others[random(others.length + 1)] ?? first
  }
  const width = random(19) + 1
  const height = random(17) + 1
  const format = pick('gray8', 'rgb8', 'rgba8')
  const samples = width * height * (format === 'gray8' ? 1 : format === 'rgb8' ? 3 : 4)
  const data = Uint8Array.from({ length: samples }, () => random(256))
  let chain = lib.fromRaw(data, { width, height, format })
  let reference = chain
  const steps: string[] = []
  const apply = async (name: string, edit: Edit) => {
    steps.push(name)
    chain = edit(chain)
    // A fresh source at every boundary prevents optimizations spanning operations.
    const pixels = await edit(reference).toRaw()
    reference = lib.fromRaw(pixels.data, {
      width: pixels.width,
      height: pixels.height,
      format: pixels.format,
    })
  }
  const rotation = pick(0, 90, 180, 270)
  await apply(`rotate ${rotation}`, (p) => p.rotate(rotation))
  if (random(2)) await apply('flip', (p) => p.flip())
  if (random(2)) await apply('flop', (p) => p.flop())
  const fit = pick('contain', 'cover', 'fill', 'inside', 'outside')
  const options = {
    width: random(14) + 1,
    height: random(14) + 1,
    kernel: pick('nearest', 'bilinear', 'cubic', 'mitchell', 'lanczos2', 'lanczos3'),
    fit,
    ...(fit === 'contain' || fit === 'cover'
      ? { position: pick('northeast', 'center', 'southwest') }
      : {}),
    withoutEnlargement: random(3) === 0 ? ('clamp' as const) : false,
  }
  await apply(JSON.stringify(options), (p) => p.resize(options))
  // For symmetric resampling the planner can move resize before orientation.
  // The reversed accumulation order can round a half sample to the adjacent byte.
  // Check that boundary separately so later edits must match exactly.
  if (options.kernel !== 'nearest' && fit !== 'cover' && fit !== 'contain') {
    const [resized, separate] = await Promise.all([chain.toRaw(), reference.toRaw()])
    const label = [seed, ...steps].join(' ')
    expect([resized.width, resized.height, resized.format], label).toEqual([
      separate.width,
      separate.height,
      separate.format,
    ])
    const close = resized.data.every((v, i) => Math.abs(v - Number(separate.data[i])) <= 1)
    expect(close, label).toEqual(true)
    reference = lib.fromRaw(resized.data, {
      width: resized.width,
      height: resized.height,
      format: resized.format,
    })
  }
  const edits: Edit[] = [
    (p) => p.to8Bit().ensureAlpha(0.5),
    (p) => p.filter(invert()),
    (p) => p.filter(adjust({ gamma: 1.15, contrast: 0.1 })),
    (p) => p.warp(border(1, '#1166aa')),
    (p) => p.rotate(90),
    (p) => p.flip(),
    (p) => p.flop(),
    (p) => p.flatten({ background: '#00ff00' }),
    (p) => p.ensureAlpha().composite(rectangle({ x: 0, y: 0, width: 1, height: 1 }, 'red')),
    (p) => p.grayscale(),
  ]
  for (let i = 0; i < 5; i++) {
    const index = random(edits.length + 1)
    const edit = edits[index]
    if (edit) await apply(String(index), edit)
    else {
      const bounds = await reference.metadata()
      const x = random(bounds.width)
      const y = random(bounds.height)
      const crop = { x, y, width: bounds.width - x, height: bounds.height - y }
      await apply(JSON.stringify(crop), (p) => p.crop(crop))
    }
  }
  const [actual, expected, metadata] = await Promise.all([
    chain.toRaw(),
    reference.toRaw(),
    chain.metadata(),
  ])
  const label = [seed, format, width, height, ...steps].join(' ')
  expect(
    [actual.width, actual.height, actual.format, metadata.width, metadata.height],
    label,
  ).toEqual([expected.width, expected.height, expected.format, expected.width, expected.height])
  expect(actual.data, label).toEqual(expected.data)
}

it('matches separate renders across seeded chains of still edits', async () => {
  for (let seed = 1; seed <= 100; seed++) await checkChain(seed)
  for (const seed of [551, 696, 706, 7152, 8791]) await checkChain(seed)
})
