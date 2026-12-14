import { describe, expect, it } from 'vitest'
import { type HevcMotionField, HevcMotionPredictor } from '../src/codecs/hevc-motion.ts'
import type { DecodedHevcPicture } from '../src/codecs/hevc-picture.ts'

const picture = (bitDepth: 8 | 10 = 8): DecodedHevcPicture => ({
  bitDepth,
  chromaFormat: 1,
  width: 32,
  height: 32,
  y: new Uint16Array(32 * 32),
  u: new Uint16Array(16 * 16),
  v: new Uint16Array(16 * 16),
})

const slice = { referenceDelta: -1, maxMergeCandidates: 5, temporalMotionVectorPrediction: true }

const predictor = (reference = picture(), target = picture(), parallelMergeLevel = 2) =>
  new HevcMotionPredictor(reference, target, slice, { parallelMergeLevel }, { log2CtbSize: 5 })

const setVector = (field: HevcMotionField, x: number, y: number, dx: number, dy = 0) => {
  const index = (y >> 2) * 8 + (x >> 2)
  field.referenceIndex[index] = 0
  field.mvX[index] = dx
  field.mvY[index] = dy
}

describe('HEVC single-reference P prediction', () => {
  it('extends picture edges and stores every covered vector in quarter-luma units', () => {
    const reference = picture()
    const target = picture()
    const motion = predictor(reference, target)
    reference.y.set([10, 20, 30, 40, 50, 60, 70, 80])
    reference.u.set([1, 2, 3, 4])
    reference.v.set([4, 3, 2, 1])
    motion.predict(0, 0, 8, 8, 0, 0, 8, 0, undefined, -8, -8, 0)
    expect([...target.y.slice(0, 8)]).toEqual([10, 10, 10, 20, 30, 40, 50, 60])
    expect([...target.u.slice(0, 4)]).toEqual([1, 1, 2, 3])
    expect([...target.v.slice(0, 4)]).toEqual([4, 4, 3, 2])
    expect([...motion.field.referenceIndex.slice(0, 11)]).toEqual([
      0, 0, -1, -1, -1, -1, -1, -1, 0, 0, -1,
    ])
    expect(motion.field.mvX[9]).toBe(-8)
    expect(motion.field.mvY[9]).toBe(-8)
  })

  it('applies quarter-luma and eighth-chroma filters to a single impulse', () => {
    const reference = picture()
    const target = picture()
    reference.y[4] = 255
    reference.u[2] = 128
    predictor(reference, target).predict(0, 0, 8, 8, 0, 0, 8, 0, undefined, 1, 0, 0)
    expect([...target.y.slice(0, 8)]).toEqual([0, 4, 0, 68, 231, 0, 16, 0])
    expect([...target.u.slice(0, 4)]).toEqual([0, 20, 116, 0])
  })

  it('keeps signed horizontal intermediates until the last pass in Main 10', () => {
    const reference = picture(10)
    const target = picture(10)
    reference.y[4 * 32 + 4] = 1023
    predictor(reference, target).predict(0, 0, 8, 8, 0, 0, 8, 0, undefined, 1, 3, 0)
    // Two negative filter taps yield a positive result, e.g. -10 and -10 at (5, 2).
    expect([...target.y.slice(64, 72)]).toEqual([0, 0, 12, 0, 0, 25, 0, 3])
    expect([...target.y.slice(96, 104)]).toEqual([0, 14, 0, 246, 840, 0, 58, 0])
  })

  it('selects spatial merge candidates, skipping duplicates and padding with zero', () => {
    const motion = predictor()
    setVector(motion, 7, 15, 9) // A1
    setVector(motion, 15, 7, 9) // B1 duplicates A1
    setVector(motion, 16, 7, 4) // B0
    setVector(motion, 7, 16, 9) // A0 duplicates A1
    setVector(motion, 7, 7, -3) // B2
    const candidates: number[] = []
    for (let index = 0; index < 5; index++) {
      motion.predict(8, 8, 8, 8, 8, 8, 8, 0, index, 0, 0, 0)
      candidates.push(motion.mvX[18] ?? 0)
    }
    expect(candidates).toEqual([9, 4, -3, 0, 0])
  })

  it('excludes the first partition from merge but allows it for AMVP', () => {
    const motion = predictor()
    motion.predict(0, 0, 8, 16, 0, 0, 16, 0, undefined, 32767, -32768, 0)
    motion.predict(8, 0, 8, 16, 0, 0, 16, 1, 0, 0, 0, 0)
    expect(motion.mvX[2]).toBe(0)
    motion.predict(8, 0, 8, 16, 0, 0, 16, 1, undefined, 1, -1, 0)
    expect(motion.mvX[2]).toBe(-32768)
    expect(motion.mvY[2]).toBe(32767)
  })

  it('shares the merge list across partitions of a small parallel CU', () => {
    const motion = predictor(picture(), picture(), 3)
    setVector(motion, 7, 15, -4)
    motion.predict(12, 8, 4, 8, 8, 8, 8, 1, 0, 0, 0, 0)
    expect(motion.mvX[19]).toBe(-4)
  })

  it('prefers the outer AMVP neighbors before adding the signaled difference', () => {
    const motion = predictor()
    setVector(motion, 7, 15, 1)
    setVector(motion, 7, 16, 2)
    setVector(motion, 15, 7, 3)
    setVector(motion, 16, 7, 4)
    motion.predict(8, 8, 8, 8, 8, 8, 8, 0, undefined, 8, 0, 0)
    expect(motion.mvX[18]).toBe(10)
    motion.predict(8, 8, 8, 8, 8, 8, 8, 0, undefined, 8, 0, 1)
    expect(motion.mvX[18]).toBe(12)
  })

  it('scales the collocated motion by picture distance and falls back to the center', () => {
    const field = { ...predictor().field, distance: 2 }
    const motion = predictor({ ...picture(), motion: field })
    setVector(field, 0, 0, 8, -4)
    setVector(field, 16, 16, -6, 10)
    motion.predict(8, 8, 8, 8, 8, 8, 8, 0, 0, 0, 0, 0)
    expect([motion.mvX[18], motion.mvY[18]]).toEqual([-3, 5])
    field.referenceIndex[36] = -1
    motion.predict(8, 8, 8, 8, 8, 8, 8, 0, undefined, 1, 1, 0)
    expect([motion.mvX[18], motion.mvY[18]]).toEqual([5, -1])
  })

  it('rejects unsupported reference formats and invalid block geometry', () => {
    expect(() => predictor(picture(10), picture())).toThrow(/matching 4:2:0/)
    expect(() => predictor({ ...picture(), chromaFormat: 3 })).toThrow(/matching 4:2:0/)
    expect(() => predictor().predict(28, 0, 8, 8, 28, 0, 8, 0, 0, 0, 0, 0)).toThrow(/out of range/)
    expect(() => predictor().predict(0, 0, 8, 8, 0, 0, 8, 0, 5, 0, 0, 0)).toThrow(/merge index/)
  })
})
