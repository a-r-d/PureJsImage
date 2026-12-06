import assert from 'node:assert/strict'
import { parentPort } from 'node:worker_threads'
import { netpbmCodec } from '../src/codec-entries/netpbm.ts'
import { createImageLibrary } from '../src/index.ts'
import { defaultImageLimits } from '../src/limits.ts'
import { prepareText, type TextFont, type TextOptions } from '../src/pipeline.ts'
import { loadFont, loadFontAsync } from '../src/text/index.ts'
import { readFace, WorkBudget } from '../src/text/outlines.ts'
import { characterMap, fontRoot, fontTables, required } from '../src/text/tables.ts'
import { woffTables } from '../src/text/woff.ts'
import { compareDecoded, copies, damagedCopies, result, startCase } from './error-handling-cases.ts'
import {
  attachedComposite,
  pairPositioningFixture,
  tableOffset,
  textFontFixture,
  woffFixture,
} from './text-font-fixture.ts'

const width = 64,
  height = 24
const header = new TextEncoder().encode(`P5\n${width} ${height}\n255\n`)
const canvas = new Uint8Array(header.length + width * height)
canvas.set(header)
const limits = {
  ...defaultImageLimits,
  maxPixels: width * height,
  maxDecodedBytes: width * height * 4,
}
const base = await createImageLibrary([netpbmCodec]).open(canvas, { limits })
const line = 'AB CE'

async function draw(font: TextFont) {
  const style: TextOptions = { font, size: 16, left: 0, top: 0, color: '#ffffff' }
  const mask = font[prepareText](line, style).render(width, height, limits, 'gray8')
  if (mask) {
    assert(Number.isInteger(mask.top) && Number.isInteger(mask.bottom))
    assert(0 <= mask.top && mask.top < mask.bottom && mask.bottom <= height)
  }
  const output = await base.text(line, style).pgm().toUint8Array()
  assert.equal(output.length, canvas.length)
  return output
}

async function render(bytes: Uint8Array, woff: boolean) {
  const asynchronous = await result(async () => draw(await loadFontAsync(bytes)))
  if (!woff) {
    const synchronous = await result(async () => draw(loadFont(bytes)))
    await compareDecoded(bytes, 'font', asynchronous, synchronous)
  }
  if (asynchronous) {
    const root = fontRoot(bytes)
    const tables = woff ? await woffTables(root) : fontTables(root)
    const face = readFace(tables)
    const map = characterMap(required(tables, 'cmap'), face.glyphs)
    const budget = new WorkBudget()
    for (const c of line) {
      const glyph = map(c.codePointAt(0) ?? 0)
      assert(glyph >= 0 && glyph < face.glyphs)
      const outline = face.outline(glyph, budget)
      assert(outline.length <= 65_536)
      assert.equal(outline.x.length, outline.length)
      assert.equal(outline.y.length, outline.length)
    }
  }
  return asynchronous
}

const simple = textFontFixture({ cmap: 4 })
const samples = [
  { id: 'simple', bytes: simple },
  {
    id: 'composite',
    bytes: textFontFixture({
      composite: attachedComposite(),
      longLoca: true,
      gpos: pairPositioningFixture(1),
    }),
  },
  { id: 'cff-subroutines', bytes: textFontFixture({ cff: {}, gpos: pairPositioningFixture(2) }) },
  { id: 'cff-cid', bytes: textFontFixture({ cff: { cid: 3 } }) },
  { id: 'woff', bytes: await woffFixture(simple) },
]
for (const { id, bytes } of samples) {
  startCase(`${id} original`)
  const woff = id === 'woff'
  const original = await render(bytes, woff)
  assert(original?.subarray(header.length).some((value) => value > 0))
  if (woff) await compareDecoded(bytes, 'woff', original, await render(simple, false))
  const root = fontRoot(bytes)
  const count = root.u16(woff ? 12 : 4)
  const end = woff ? 44 + 20 * count : 12 + 16 * count
  const layoutTables = ['glyf', 'loca', 'CFF ', 'cmap', 'kern', 'GPOS']
  const tables = Array.from({ length: count }, (_, i) => {
    const entry = woff ? 44 + 20 * i : 12 + 16 * i
    const start = root.u32(entry + (woff ? 4 : 8))
    const size = root.u32(entry + (woff ? 8 : 12))
    const selected = woff ? size < root.u32(entry + 12) : layoutTables.includes(root.tag(entry))
    return { start, end: start + size, selected }
  })
  let inTable = 0
  let inSelected = 0
  for (const { at, input } of damagedCopies(id, bytes, copies, end)) {
    const table = tables.find(({ start, end }) => at >= start && at < end)
    if (table) inTable++
    if (table?.selected) inSelected++
    await render(input, woff)
  }
  parentPort?.postMessage({
    summary: `${id}: ${inTable}/${copies} edits starting in tables, ${inSelected}/${copies} in ${woff ? 'compressed streams' : 'outline, mapping or positioning tables'}`,
  })
  for (const length of [7, end - 1, bytes.length - 4]) {
    startCase(`${id} truncation`)
    assert.equal(await render(bytes.subarray(0, length), woff), undefined)
  }
}

const loca = tableOffset(simple, 'loca')
const square = tableOffset(simple, 'glyf') + 2 * new DataView(simple.buffer).getUint16(loca + 4)
const woff = await woffFixture(simple)
for (const [label, original, edit] of [
  ['table offset', simple, (v: DataView) => v.setUint32(12 + 8, simple.length)],
  ['table length', simple, (v: DataView) => v.setUint32(12 + 12, simple.length)],
  ['loca entry', simple, (v: DataView) => v.setUint16(loca + 4, simple.length)],
  ['contour count', simple, (v: DataView) => v.setUint16(square, 3)],
  ['point count', simple, (v: DataView) => v.setUint16(square + 10, 9)],
  ['WOFF file size', woff, (v: DataView) => v.setUint32(8, woff.length - 1)],
  ['WOFF expanded size', woff, (v: DataView) => v.setUint32(16, simple.length + 4)],
] as const) {
  startCase(label)
  const damaged = original.slice()
  edit(new DataView(damaged.buffer))
  assert.equal(await render(damaged, original === woff), undefined, label)
}

for (const cid of [undefined, 3] as const) {
  for (const [label, charstring] of [
    ['reserved operator', [0, 14]],
    ['absent local subroutine', [33, 10, 14]],
    ['absent global subroutine', [33, 29, 14]],
  ] as const) {
    startCase(label)
    const cff = { ...(cid === undefined ? {} : { cid }), charstring: [...charstring] }
    assert.equal(await render(textFontFixture({ cff }), false), undefined, label)
  }
}
