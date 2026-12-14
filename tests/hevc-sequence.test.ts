import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { inspectHevcPps, inspectHevcSps, readHevcSliceData } from '../src/codecs/hevc.ts'
import { decodeHevcIntraPicture } from '../src/codecs/hevc-picture.ts'

const bytes = (base64: string): Uint8Array => Buffer.from(base64, 'base64')

// x265 encoded a 32x32 red sequence with keyint=2, bframes=0 and open GOP.
// For the TRAIL_R intra case, the CRA header was rewritten without the IRAP
// flag and byte-aligned again. FFmpeg decoded both streams to the same YUV.
const sps = inspectHevcSps(bytes('QgEBAWAAAAMAkAAAAwAAAwAeoEIIWWSrkyvAWgIAAAMAAgAAAwAEEA=='))
const pps = inspectHevcPps(bytes('RAHBc9CJ'))
const parameters = { sps: [sps], pps: [pps] }

describe('HEVC sequence slice headers', () => {
  it.each([
    { type: 21, picture: 'KgGsCPXKgPcEA//cc2/7Pkh9ZS8=' },
    { type: 1, picture: 'AgHYEeuV9wQD/9xzb/s+SH1lLw==' },
  ])('reconstructs NAL type $type independently', ({ type, picture }) => {
    const { y, u, v } = decodeHevcIntraPicture(bytes(picture), type, parameters)
    const hash = createHash('sha256')
    for (const plane of [y, u, v]) hash.update(Uint8Array.from(plane))
    expect(hash.digest('hex')).toBe(
      'ffcb5e22013d3f42d9260f7c1e54f2bb082876dda77c7231c6088f331139f186',
    )
  })

  it('reads the x265 P slice with inline references and default weights', () => {
    expect(readHevcSliceData(bytes('AgHQCX4QxvD1fA=='), 1, parameters)).toMatchObject({
      sliceType: 1,
      sliceQp: 25,
      pocLsb: 1,
      referenceDelta: -1,
      temporalMotionVectorPrediction: true,
      maxMergeCandidates: 3,
      cabacInitFlag: false,
      cabacBitOffset: 48,
    })
  })

  it('selects an earlier key picture using the indexed SPS set', () => {
    const sets = Array.from({ length: 9 }, (_, i) => [{ delta: -i - 1, used: true }])
    const indexed = {
      sps: [{ ...sps, shortTermReferenceSets: sets }],
      pps: [{ ...pps, cabacInitializationPresent: true, weightedPrediction: false }],
    }
    // POC 4, set index 3, temporal prediction, luma SAO and alternate CABAC.
    const nal = Uint8Array.of(0, 1, 0xd0, 0x24, 0xf3, 0x58, 0x80, 0)
    expect(readHevcSliceData(nal, 0, indexed)).toMatchObject({
      pocLsb: 4,
      referenceDelta: -4,
      maxMergeCandidates: 5,
      cabacInitFlag: true,
      cabacBitOffset: 32,
    })
  })

  it('rejects unsupported B slices, missing L0 references and non-default weights', () => {
    const b = Uint8Array.of(2, 1, 0xe0)
    expect(() => readHevcSliceData(b, 1, parameters)).toThrow('HEVC B slices are unsupported')
    const missing = bytes('AgHQCX4QxvD1fA==')
    missing[4] = 0x6e // clear used_by_curr_pic_s0_flag
    expect(() => readHevcSliceData(missing, 1, parameters)).toThrow('no valid L0 reference')
    const weighted = bytes('AgHQCX4QxvD1fA==')
    weighted[6] = 0xe6 // set luma_weight_l0_flag
    expect(() => readHevcSliceData(weighted, 1, parameters)).toThrow(
      'non-default prediction weights',
    )
  })

  it('checks SPS references before reading the slice QP', () => {
    // Same TRAIL_R payload with short_term_ref_pic_set_sps_flag and index zero.
    const nal = bytes('AgHYFcqA9wQD/9xzb/s+SH1lLw==')
    expect(() => readHevcSliceData(nal, 1, parameters)).toThrow('missing short-term reference set')
    const sets = { ...sps, shortTermReferenceSets: [[], []] }
    expect(readHevcSliceData(nal, 1, { pps: [pps], sps: [sets] })).toMatchObject({
      sliceQp: 24,
      cabacBitOffset: 32,
    })
  })

  it('bounds inline reference prediction and long-term indices', () => {
    const sets = { ...sps, shortTermReferenceSets: [[], []] }
    // A predicted inline set, with delta_idx_minus1 set to 0 and then 2.
    const predicted = bytes('AgHYE05U9wQD/9xzb/s+SH1lLw==')
    const invalid = bytes('AgHYEtOV9wQD/9xzb/s+SH1lLw==')
    const config = { pps: [pps], sps: [sets] }
    expect(readHevcSliceData(predicted, 1, config).sliceQp).toBe(24)
    expect(() => readHevcSliceData(invalid, 1, config)).toThrow(
      'short-term reference set is invalid',
    )
    // One long-term picture selected from the SPS, with no extra POC cycle.
    const longTerm = bytes('AgHYFKcq9wQD/9xzb/s+SH1lLw==')
    const withLongTerm = { pps: [pps], sps: [{ ...sets, longTermPictureCount: 2 }] }
    expect(readHevcSliceData(longTerm, 1, withLongTerm).sliceQp).toBe(24)
  })
})
