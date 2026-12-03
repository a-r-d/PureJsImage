import { limitExceeded } from '../errors.ts'
import { badFont, type Table } from './tables.ts'
import type { cffData } from './cff-data.ts'
import type { Outline, WorkBudget } from './outlines.ts'

type Program = ReturnType<typeof cffData>

const invalidArgs = () => badFont('invalid Type 2 operands')
const requireArgs = (valid: boolean) => {
  if (!valid) throw invalidArgs()
}

/** Escaped operators that leave values on the stack, shared across subroutine calls. */
function calculate(
  op: number,
  stack: number[],
  transient: Float64Array,
  random: () => number,
): void {
  const pop = () => {
    const v = stack.pop()
    if (v === undefined) throw invalidArgs()
    return v
  }
  const index = (n: number, limit: number) => {
    requireArgs(Number.isInteger(n) && n >= 0 && n < limit)
    return n
  }
  let result: number
  switch (op) {
    case 0:
      return // obsolete dotsection hint
    case 3:
    case 4:
    case 10:
    case 11:
    case 12:
    case 15:
    case 24: {
      const b = pop(),
        a = pop()
      switch (op) {
        case 3:
          result = Number(Boolean(a && b))
          break
        case 4:
          result = Number(Boolean(a || b))
          break
        case 10:
          result = a + b
          break
        case 11:
          result = a - b
          break
        case 12:
          result = a / b
          break
        case 15:
          result = Number(a === b)
          break
        default:
          result = a * b
      }
      break
    }
    case 5:
      result = Number(!pop())
      break
    case 9:
      result = Math.abs(pop())
      break
    case 14:
      result = -pop()
      break
    case 18:
      pop()
      return
    case 20: {
      const i = index(pop(), 32)
      transient[i] = pop()
      return
    }
    case 21:
      result = transient[index(pop(), 32)] ?? 0
      break
    case 22: {
      const v2 = pop(),
        v1 = pop(),
        s2 = pop(),
        s1 = pop()
      result = v1 <= v2 ? s1 : s2
      break
    }
    case 23:
      result = random()
      break
    case 26:
      result = Math.sqrt(pop())
      break
    case 27:
      result = pop()
      stack.push(result)
      break
    case 28: {
      const b = pop(),
        a = pop()
      stack.push(b, a)
      return
    }
    case 29: {
      const i = index(Math.max(0, pop()), stack.length)
      result = stack[stack.length - 1 - i] ?? 0
      break
    }
    case 30: {
      const shift = pop(),
        n = index(pop(), stack.length + 1)
      requireArgs(Number.isSafeInteger(shift))
      if (n) {
        const count = ((shift % n) + n) % n
        stack.splice(stack.length - n, 0, ...stack.splice(stack.length - count, count))
      }
      return
    }
    default:
      throw badFont('reserved Type 2 escaped operator')
  }
  if (!Number.isFinite(result) || Math.abs(result) > 0x7fffffff) throw invalidArgs()
  if (stack.length >= 48) throw limitExceeded('Type 2 argument stack limit exceeded')
  stack.push(result)
}

/** Execute once for bounds/count and again into exactly sized arrays on a glyph-mask miss. */
export function type2Glyph(data: Program, id: number, budget: WorkBudget, out?: Outline) {
  let length = 0,
    work = 0
  let xMin = Infinity,
    yMin = Infinity,
    xMax = -Infinity,
    yMax = -Infinity
  const draw = (glyph: number, originX: number, originY: number, component: boolean): void => {
    const fd = data.font(glyph)
    const stack: number[] = []
    let transient: Float64Array | undefined
    let seed = glyph + 1
    const random = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return (seed + 1) / 4294967296
    }
    let x = originX,
      y = originY,
      hints = 0,
      widthSeen = false,
      open = false
    const point = (dx: number, dy: number, flags: number) => {
      x += dx
      y += dy
      const px = fd.a * x + fd.c * y + fd.e
      const py = fd.b * x + fd.d * y + fd.f
      if (!(Math.abs(px) <= 0x7fffff && Math.abs(py) <= 0x7fffff))
        throw badFont('CFF coordinate out of range')
      if (length >= 65536) throw limitExceeded('Type 2 point limit exceeded')
      if (out) {
        if (length >= out.length) throw badFont('inconsistent CFF point count')
        out.x[length] = px
        out.y[length] = py
        out.flags[length] = flags
      } else {
        xMin = Math.min(xMin, px)
        yMin = Math.min(yMin, py)
        xMax = Math.max(xMax, px)
        yMax = Math.max(yMax, py)
      }
      length++
    }
    const close = () => {
      if (open && out) out.flags[length - 1] = (out.flags[length - 1] ?? 0) | 2
      open = false
    }
    const curve = (
      dx1: number,
      dy1: number,
      dx2: number,
      dy2: number,
      dx3: number,
      dy3: number,
    ) => {
      point(dx1, dy1, 4)
      point(dx2, dy2, 4)
      point(dx3, dy3, 1)
    }
    const arg = (i: number) => stack[i] ?? 0 // operand counts checked at each operator
    const path = (op: number, esc: number, n: number) => {
      // rlineto, hlineto, vlineto
      if (op === 5 || op === 6 || op === 7) {
        requireArgs(n > 0 && (op !== 5 || !(n % 2)))
        // rlineto, hlineto, vlineto
        if (op === 5) for (let i = 0; i < n; i += 2) point(arg(i), arg(i + 1), 1)
        else
          for (let i = 0; i < n; i++) {
            const horizontal = (i % 2 === 0) === (op === 6)
            point(horizontal ? arg(i) : 0, horizontal ? 0 : arg(i), 1)
          }
      } else if (op === 8 || op === 24 || op === 25) {
        // rrcurveto, rcurveline, rlinecurve
        const linesFirst = op === 25
        const lineArgs = linesFirst ? n - 6 : op === 24 ? 2 : 0
        requireArgs(
          lineArgs >= (op === 8 ? 0 : 2) &&
            lineArgs % 2 === 0 &&
            n - lineArgs >= 6 &&
            (n - lineArgs) % 6 === 0,
        )
        let i = 0
        if (linesFirst) for (; i < lineArgs; i += 2) point(arg(i), arg(i + 1), 1)
        const end = linesFirst ? n : n - lineArgs
        for (; i < end; i += 6)
          curve(arg(i), arg(i + 1), arg(i + 2), arg(i + 3), arg(i + 4), arg(i + 5))
        if (op === 24) point(arg(i), arg(i + 1), 1)
      } else if (op === 26 || op === 27) {
        requireArgs(n >= 4 && n % 4 <= 1)
        // vvcurveto and hhcurveto take an optional leading cross-axis delta.
        const vertical = op === 26
        let i = n % 4
        let extra = i ? arg(0) : 0
        for (; i < n; i += 4) {
          if (vertical) curve(extra, arg(i), arg(i + 1), arg(i + 2), 0, arg(i + 3))
          else curve(arg(i), extra, arg(i + 1), arg(i + 2), arg(i + 3), 0)
          extra = 0
        }
      } else if (op === 30 || op === 31) {
        requireArgs(n >= 4 && n % 4 <= 1)
        // vhcurveto and hvcurveto alternate axes and may end with one extra delta.
        let horizontal = op === 31
        for (let i = 0; i + 3 < n; i += 4) {
          const extra = i + 5 === n ? arg(i + 4) : 0
          if (horizontal) curve(arg(i), 0, arg(i + 1), arg(i + 2), extra, arg(i + 3))
          else curve(0, arg(i), arg(i + 1), arg(i + 2), arg(i + 3), extra)
          horizontal = !horizontal
        }
      } else if (op === 12 && esc >= 34 && esc <= 37) {
        // Unhinted hflex, flex, hflex1 and flex1 each emit two cubics.
        if (esc === 34) {
          requireArgs(n === 7)
          curve(arg(0), 0, arg(1), arg(2), arg(3), 0)
          curve(arg(4), 0, arg(5), -arg(2), arg(6), 0)
        } else if (esc === 36) {
          requireArgs(n === 9)
          curve(arg(0), arg(1), arg(2), arg(3), arg(4), 0)
          curve(arg(5), 0, arg(6), arg(7), arg(8), -(arg(1) + arg(3) + arg(7)))
        } else {
          requireArgs(n === (esc === 35 ? 13 : 11))
          let dx = arg(10),
            dy = arg(11)
          if (esc === 37) {
            const sx = arg(0) + arg(2) + arg(4) + arg(6) + arg(8)
            const sy = arg(1) + arg(3) + arg(5) + arg(7) + arg(9)
            if (Math.abs(sx) > Math.abs(sy)) dy = -sy
            else {
              dy = dx
              dx = -sx
            }
          }
          curve(arg(0), arg(1), arg(2), arg(3), arg(4), arg(5))
          curve(arg(6), arg(7), arg(8), arg(9), dx, dy)
        }
      } else throw badFont('reserved Type 2 operator')
    }
    const run = (code: Table, depth: number): boolean => {
      // Charge each invocation, including repeated calls to the same subroutine.
      work += code.length + 1
      if (code.length > 65535 || work > 262144)
        throw limitExceeded('Type 2 glyph work limit exceeded')
      budget.spend(code.length + 1)
      for (let at = 0; at < code.length; ) {
        const op = code.u8(at++)
        if (op >= 32 || op === 28) {
          if (stack.length >= 48) throw limitExceeded('Type 2 argument stack limit exceeded')
          if (op === 28) {
            stack.push(code.i16(at))
            at += 2
          } else if (op === 255) {
            stack.push((code.u32(at) | 0) / 65536)
            at += 4
          } else if (op <= 246) stack.push(op - 139)
          else if (op <= 250) stack.push((op - 247) * 256 + code.u8(at++) + 108)
          else stack.push(-(op - 251) * 256 - code.u8(at++) - 108)
          continue
        }
        if (op === 10 || op === 29) {
          const subrs = op === 10 ? fd.local : data.global
          const n = stack.pop()
          if (!subrs || n === undefined) throw badFont('missing Type 2 subroutine')
          if (depth >= 10) throw limitExceeded('Type 2 subroutine depth limit exceeded')
          const bias = subrs.count < 1240 ? 107 : subrs.count < 33900 ? 1131 : 32768
          if (run(subrs.get(n + bias), depth + 1)) return true
          continue
        }
        if (op === 11) {
          if (!depth) throw badFont('Type 2 return outside subroutine')
          return false
        }
        const esc = op === 12 ? code.u8(at++) : -1
        if (op === 12 && esc < 34) {
          transient ??= new Float64Array(32)
          calculate(esc, stack, transient, random)
          continue
        }
        let n = stack.length
        const stem = op === 1 || op === 3 || op === 18 || op === 23
        const mask = op === 19 || op === 20
        const move = op === 4 || op === 21 || op === 22
        if (!widthSeen && (stem || mask || move || op === 14)) {
          // The first stack-clearing operator may carry a width. OpenType uses hmtx.
          const width = stem || mask || op === 14 ? n % 2 : n === (op === 21 ? 3 : 2)
          if (width) {
            stack.shift()
            n--
          }
          widthSeen = true
        }
        if (stem || mask) {
          requireArgs(!(n % 2) && (mask || n >= 2))
          hints += n / 2
          if (hints > 96) throw limitExceeded('Type 2 stem hint limit exceeded')
          if (mask) {
            const bytes = Math.ceil(hints / 8)
            code.check(at, bytes)
            at += bytes
          }
        } else if (move) {
          requireArgs(n === (op === 21 ? 2 : 1))
          close()
          open = true
          point(op === 4 ? 0 : arg(0), op === 22 ? 0 : arg(op === 4 ? 0 : 1), 1)
        } else if (op === 14) {
          requireArgs(n === 0 || (n === 4 && !open && !component))
          close()
          if (n) {
            draw(data.accent(arg(2)), originX, originY, true)
            draw(data.accent(arg(3)), originX + arg(0), originY + arg(1), true)
          }
          return true
        } else {
          if (!open) throw badFont('Type 2 path lacks a moveto')
          path(op, esc, n)
        }
        stack.length = 0
      }
      throw badFont('unterminated Type 2 charstring')
    }
    run(data.programs.get(glyph), 0)
  }
  draw(id, 0, 0, false)
  return { length, xMin, yMin, xMax, yMax }
}
