// OpenType GPOS PairPos formats 1 and 2. This horizontal layout supports default
// Latin/DFLT kern lookups that change the first glyph's xAdvance.
import { limitExceeded } from '../errors.ts'
import { badFont, lowerBound, type Table } from './tables.ts'

type Pair = (left: number, right: number) => number | undefined
type Index = (glyph: number) => number

function child(t: Table, at: number): Table {
  const offset = t.u16(at)
  if (!offset) throw badFont('null GPOS offset')
  return t.slice(offset)
}

function tagged(list: Table, wanted: string): Table | undefined {
  const n = list.u16(0)
  list.check(2, 6 * n)
  for (let i = 0; i < n; i++) if (list.tag(2 + 6 * i) === wanted) return child(list, 6 + 6 * i)
  return undefined
}

interface ParseBudget {
  records: number
}

function spend(budget: ParseBudget, records: number): void {
  budget.records -= records
  if (budget.records < 0) throw limitExceeded('GPOS pair data exceeds parsing limit')
}

/** Coverage gives an index for a glyph. A ClassDef gives zero for unlisted glyphs. */
function glyphIndex(
  t: Table,
  glyphs: number,
  classes: number | undefined,
  budget: ParseBudget,
): { index: Index; count: number } {
  const coverage = classes === undefined
  const missing = coverage ? -1 : 0
  const format = t.u16(0)
  if (format === 1 && !coverage) {
    const first = t.u16(2),
      count = t.u16(4)
    t.check(6, count * 2)
    if (first + count > glyphs) throw badFont('GPOS class glyph out of range')
    spend(budget, count)
    for (let i = 0; i < count; i++)
      if (t.u16(6 + i * 2) >= classes) throw badFont('GPOS class out of range')
    return {
      count,
      index: (g) => (g >= first && g < first + count ? t.u16(6 + (g - first) * 2) : 0),
    }
  }
  const count = t.u16(2)
  spend(budget, count)
  if (format === 1) {
    t.check(4, count * 2)
    const key = (i: number) => t.u16(4 + i * 2)
    let prev = -1
    for (let i = 0; i < count; i++) {
      const g = key(i)
      if (g <= prev || g >= glyphs) throw badFont('invalid GPOS coverage glyphs')
      prev = g
    }
    return {
      count,
      index: (g) => {
        const i = lowerBound(count, key, g)
        return i < count && key(i) === g ? i : missing
      },
    }
  }
  if (format !== 2) throw badFont('invalid GPOS coverage or class format')
  t.check(4, count * 6)
  const end = (i: number) => t.u16(6 + i * 6)
  let total = 0,
    prev = -1
  for (let i = 0; i < count; i++) {
    const first = t.u16(4 + i * 6),
      last = end(i),
      value = t.u16(8 + i * 6)
    if (
      first <= prev ||
      first > last ||
      last >= glyphs ||
      (coverage ? value !== total : value >= classes)
    ) {
      throw badFont('invalid GPOS range')
    }
    total += last - first + 1
    prev = last
  }
  return {
    count: total,
    index: (g) => {
      const i = lowerBound(count, end, g)
      if (i === count) return missing
      const first = t.u16(4 + i * 6)
      if (g < first) return missing
      const value = t.u16(8 + i * 6)
      return coverage ? value + g - first : value
    },
  }
}

function pairSubtable(t: Table, glyphs: number, budget: ParseBudget): Pair | undefined {
  const format = t.u16(0)
  if (t.u16(4) !== 4 || t.u16(6) !== 0) return undefined
  const coverage = glyphIndex(child(t, 2), glyphs, undefined, budget)
  if (format === 1) {
    const count = t.u16(8)
    if (count !== coverage.count) throw badFont('GPOS coverage and pair set counts differ')
    t.check(10, count * 2)
    spend(budget, count)
    for (let i = 0; i < count; i++) {
      const data = child(t, 10 + i * 2)
      const pairs = data.u16(0)
      spend(budget, pairs)
      data.check(2, pairs * 4)
      let prev = -1
      for (let j = 0; j < pairs; j++) {
        const g = data.u16(2 + j * 4)
        if (g <= prev || g >= glyphs) throw badFont('invalid GPOS pair order')
        prev = g
      }
    }
    return (left, right) => {
      const index = coverage.index(left)
      if (index < 0) return undefined
      // Search the validated records in the owned font bytes without expanding the pair sets.
      const at = t.u16(10 + index * 2)
      const count = t.u16(at)
      const key = (i: number) => t.u16(at + 2 + i * 4)
      const i = lowerBound(count, key, right)
      return i < count && key(i) === right ? t.i16(at + 4 + i * 4) : undefined
    }
  }
  if (format === 2) {
    const rows = t.u16(12),
      cols = t.u16(14)
    if (!rows || !cols) throw badFont('empty GPOS class matrix')
    t.check(16, 2 * rows * cols)
    const l = glyphIndex(child(t, 8), glyphs, rows, budget).index
    const r = glyphIndex(child(t, 10), glyphs, cols, budget).index
    return (left, right) =>
      coverage.index(left) < 0 ? undefined : t.i16(16 + 2 * (l(left) * cols + r(right)))
  }
  throw badFont('invalid GPOS pair positioning format')
}

export function gposKerning(
  table: Table | undefined,
  glyphs: number,
): ((left: number, right: number) => number) | undefined {
  if (table?.u16(0) !== 1) return undefined
  const scripts = child(table, 4)
  const script = tagged(scripts, 'latn') ?? tagged(scripts, 'DFLT')
  if (!script?.u16(0)) return undefined
  const lang = child(script, 0)
  if (!lang.u16(4) && lang.u16(2) === 65535) return undefined
  const features = child(table, 6),
    lookups = child(table, 8)
  const n = lang.u16(4),
    featureCount = features.u16(0),
    lookupCount = lookups.u16(0)
  lang.check(6, n * 2)
  features.check(2, 6 * featureCount)
  lookups.check(2, 2 * lookupCount)
  const indexes = new Set<number>()
  const budget = { records: 262144 }
  for (let i = -1; i < n; i++) {
    const index = i < 0 ? lang.u16(2) : lang.u16(6 + i * 2)
    if (i < 0 && index === 65535) continue
    if (index >= featureCount) throw badFont('GPOS feature index out of range')
    if (features.tag(2 + 6 * index) !== 'kern') continue
    const feature = child(features, 6 + 6 * index)
    const count = feature.u16(2)
    feature.check(4, count * 2)
    spend(budget, count)
    for (let j = 0; j < count; j++) {
      const id = feature.u16(4 + j * 2)
      if (id >= lookupCount) throw badFont('GPOS lookup index out of range')
      indexes.add(id)
    }
  }
  const groups: Pair[][] = []
  let pairCount = 0
  for (const index of [...indexes].sort((a, b) => a - b)) {
    const lookup = child(lookups, 2 + index * 2)
    const type = lookup.u16(0)
    // Mark filtering, contextual positioning and alternate language systems need shaping.
    if ((type !== 2 && type !== 9) || (lookup.u16(2) & ~1) !== 0) continue
    const count = lookup.u16(4)
    lookup.check(6, count * 2)
    spend(budget, count)
    const group: Pair[] = []
    for (let i = 0; i < count; i++) {
      let sub = child(lookup, 6 + i * 2)
      if (type === 9) {
        if (sub.u16(0) !== 1 || sub.u16(2) !== 2) continue
        const offset = sub.u32(4)
        if (offset < 8) throw badFont('invalid extended GPOS offset')
        sub = sub.slice(offset)
      }
      const pair = pairSubtable(sub, glyphs, budget)
      if (pair) {
        if (++pairCount > 64) throw limitExceeded('Too many GPOS pair subtables')
        group.push(pair)
      }
    }
    if (group.length) groups.push(group)
  }
  if (!groups.length) return undefined
  return (a, b) => {
    let total = 0
    for (const group of groups) {
      for (const pair of group) {
        const v = pair(a, b)
        if (v !== undefined) {
          total += v
          break
        }
      }
    }
    return total
  }
}
