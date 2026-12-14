import type { NumericArray } from '../../src/scientific/numeric-tile.ts'
import { expect } from 'vitest'

// The first two results stay live across next(). Releasing the first late must
// never authorize overwriting the second. Only the third may be recycled.
export const checkReleasedBlocks = async (
  blocks: AsyncIterable<{
    readonly data: NumericArray
    readonly release?: () => void
  }>,
) => {
  const iterator = blocks[Symbol.asyncIterator]()
  const next = async () => {
    const result = await iterator.next()
    if (result.done) throw new Error('Expected another block')
    return result.value
  }
  const first = await next()
  const second = await next()
  expect(first.data.buffer).not.toBe(second.data.buffer)
  const held = second.data.slice()
  first.release?.()
  first.release?.()
  const third = await next()
  expect(second.data).toEqual(held)
  expect(third.data.buffer).not.toBe(second.data.buffer)
  const reusable = third.data.buffer
  const previous = third.data.slice()
  third.release?.()
  const fourth = await next()
  expect(fourth.data.buffer).toBe(reusable)
  expect(fourth.data).not.toEqual(previous)
  fourth.release?.()
  const last = await next()
  expect(last.data.byteLength).toBeLessThan(previous.byteLength)
  expect(second.data).toEqual(held)
  second.release?.()
  last.release?.()
  expect((await iterator.next()).done).toBe(true)
}
