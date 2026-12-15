import { describe, expect, it } from 'vitest'
import { applyHevcDeblocking, type HevcDeblockInter } from '../src/codecs/hevc-deblock.ts'

// Two flat blocks separated by an eight-level step. At QP 25 a weak
// boundary clips luma by one level, and an intra boundary by two.
const edge = (horizontal = false, bitDepth: 8 | 10 = 8) => {
  const inter: HevcDeblockInter = {
    lumaCbf: new Uint8Array(64),
    mvX: new Int16Array(64),
    mvY: new Int16Array(64),
    predictionHorizontal: new Uint8Array(64),
    predictionVertical: new Uint8Array(64),
    referenceIndex: new Int8Array(64),
  }
  const qp = new Int8Array(16).fill(25)
  const edges = {
    qpMap: { data: qp, width: 4, log2Size: 3 },
    heightIn4x4: 8,
    widthIn4x4: 8,
    horizontal: new Uint8Array(64),
    vertical: new Uint8Array(64),
    inter,
  }
  const q = horizontal ? 32 : 4
  const p = q - (horizontal ? 8 : 1)
  const prediction = horizontal ? inter.predictionHorizontal : inter.predictionVertical
  const transform = horizontal ? edges.horizontal : edges.vertical
  const plane = (width: number) =>
    Uint16Array.from({ length: width * width }, (_, index) => {
      const position = horizontal ? Math.floor(index / width) : index % width
      return (position < width / 2 ? 100 : 108) << (bitDepth - 8)
    })
  const samples = (data: Uint16Array, width: number) => {
    const step = horizontal ? width : 1
    const offset = (width / 2) * step
    return [data[offset - step], data[offset]]
  }
  const filter = () => {
    const y = plane(32)
    const u = plane(16)
    const v = plane(16)
    applyHevcDeblocking(y, u, v, 32, 32, edges, {
      betaOffset: 0,
      bitDepth,
      cbQpOffset: 0,
      crQpOffset: 0,
      qp: 25,
      tcOffset: 0,
    })
    return { y: samples(y, 32), u: samples(u, 16), v: samples(v, 16) }
  }
  return { filter, inter, p, prediction, q, transform, qp }
}

describe('HEVC P-slice deblocking', () => {
  it('uses luma residuals only across transform boundaries', () => {
    const { filter, inter, p, prediction, q, transform } = edge()
    prediction[q] = 1
    inter.lumaCbf[p] = 1
    expect(filter().y).toEqual([100, 108])
    prediction[q] = 0
    transform[q] = 1
    expect(filter()).toEqual({ y: [101, 107], u: [100, 108], v: [100, 108] })
    inter.lumaCbf[p] = 0
    inter.lumaCbf[q] = 1
    expect(filter().y).toEqual([101, 107])
  })

  it('requires a full sample of motion difference in either component', () => {
    const { filter, inter, p, prediction, q } = edge(true)
    prediction[q] = 1
    inter.mvX[p] = 3
    inter.mvY[q] = -3
    expect(filter().y).toEqual([100, 108])
    inter.mvY[q] = -4
    expect(filter().y).toEqual([101, 107])
    inter.mvY[q] = 0
    inter.mvX[p] = 4
    expect(filter().y).toEqual([101, 107])
  })

  it('distinguishes reference changes from intra blocks and gates chroma', () => {
    const { filter, inter, p, prediction, q } = edge()
    inter.referenceIndex[p] = 1
    expect(filter().y).toEqual([100, 108])
    prediction[q] = 1
    expect(filter()).toEqual({ y: [101, 107], u: [100, 108], v: [100, 108] })
    inter.referenceIndex[q] = -1
    expect(filter()).toEqual({ y: [102, 106], u: [102, 106], v: [102, 106] })
  })

  it('rounds up the adjacent QP average and scales thresholds for 10-bit planes', () => {
    const { filter, inter, qp, q, transform } = edge(true, 10)
    transform[q] = 1
    inter.lumaCbf[q] = 1
    qp[4] = 26
    qp[8] = 27
    expect(filter().y).toEqual([408, 424])
    qp[8] = 26
    expect(filter().y).toEqual([404, 428])
  })
})
