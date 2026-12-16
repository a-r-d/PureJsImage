// Shared by the Node slow tier and Playwright. Each runtime executes the encoder once
// against the same full result. Recheck all four runtimes before updating a reference.
export const exhaustiveJpegXl = process.env.PUREJSIMAGE_JPEGXL_EXHAUSTIVE === '1'

const gradient = {
  samples: 2049 * 2048 * 4,
  inputChecksum: 2068954295,
  alphaError: 0,
  ownedLive: 0,
  ownedAllocations: 0,
}
const fine = {
  ...gradient,
  meanColorError: 1.5778136184317553,
  decodedChecksum: 216671879,
}

export const dcResults = {
  small: {
    ...gradient,
    samples: 513 * 257 * 4,
    inputChecksum: 3720133924,
    bytes: 2393,
    encodedChecksum: 1569612896,
    decodedChecksum: 4003423285,
    meanColorError: 2.25488024716641,
    ownedPeak: 6513724,
  },
  large: {
    ...gradient,
    bytes: 43736,
    encodedChecksum: 1447552200,
    decodedChecksum: 1202901999,
    meanColorError: 2.2578711223462666,
    ownedPeak: 27144125,
  },
  recovery: {
    ...gradient,
    bytes: 56962,
    encodedChecksum: 2841516987,
    decodedChecksum: 164368939,
    meanColorError: 2.2784585277879454,
    rejectedAllocations: 1,
    ownedPeak: 10325765,
  },
  fine: {
    ...fine,
    bytes: 1497124,
    encodedChecksum: 2751884134,
    ownedPeak: 27376341,
  },
  fineRecovery: {
    ...fine,
    bytes: 1497084,
    encodedChecksum: 2725775188,
    rejectedAllocations: 1,
    ownedPeak: 10525141,
  },
}

const luma = {
  samples: (257 * 8 - 3) * (256 * 8 - 1) * 4,
  decodedChecksum: 1149190164,
  alphaError: 0,
  colorMinimum: 206,
  colorMaximum: 255,
  propagated: false,
  callerPreserved: true,
  live: 0,
  allocations: 0,
  hits: 2,
}
const median = { ...luma, bytes: 56033, encodedChecksum: 981795838, peak: 8293695 }

const originalLuma = [
  { ...luma, bytes: 63675, encodedChecksum: 2023844348, peak: 6670070, groupHits: 0 },
  { ...median, groupHits: 1 },
  { ...median, groupHits: 5981 },
]

// 257 × 4 blocks crosses a DC boundary and the 1,024-block clustered ANS gate.
// The final AC group and both image edges are partial.
const strip = {
  ...luma,
  samples: (257 * 8 - 3) * (4 * 8 - 1) * 4,
  decodedChecksum: 3688123650,
  colorMinimum: 173,
}
const stripMedian = { ...strip, bytes: 2241, encodedChecksum: 4032936398, peak: 6669881 }
const stripLuma = [
  { ...strip, bytes: 2287, encodedChecksum: 3740509180, peak: 4471191, groupHits: 0 },
  { ...stripMedian, groupHits: 1 },
  { ...stripMedian, groupHits: 3598 },
]

export const lumaFixture = exhaustiveJpegXl
  ? { blocks: [257, 256] as const, results: originalLuma, exhaustive: true }
  : { blocks: [257, 4] as const, results: stripLuma, exhaustive: false }

const patches = {
  ownedLive: 0,
  frames: [
    ['reference', 'modular', 0],
    ['regular', 'modular', 2],
  ],
}
const rgb = { ...patches, format: 'rgb8', samples: 512 * 512 * 3 }
const rgba = { ...patches, format: 'rgba8', samples: 512 * 512 * 4 }
export const patchResults = {
  rgb8: {
    pale: { ...rgb, bytes: 2744, checksum: 3470853763 },
    flat: { ...rgb, bytes: 2561, checksum: 2975630780 },
  },
  rgba8: {
    pale: { ...rgba, bytes: 3478, checksum: 3826102504 },
    flat: { ...rgba, bytes: 2988, checksum: 1001686698 },
  },
}

const originalLearned = {
  8: {
    1024: {
      depth: 8,
      width: 1024,
      bytes: 430875,
      referenceBytes: 581246,
      checksum: 511242742,
      samples: 1052672,
      ownedLive: 0,
    },
    1025: {
      depth: 8,
      width: 1025,
      bytes: 434767,
      referenceBytes: 519861,
      checksum: 3355672960,
      samples: 1053700,
      ownedLive: 0,
    },
  },
  16: {
    1024: {
      depth: 16,
      width: 1024,
      bytes: 1202484,
      referenceBytes: 1296974,
      checksum: 195371090,
      samples: 2105344,
      ownedLive: 0,
    },
    1025: {
      depth: 16,
      width: 1025,
      bytes: 1206392,
      referenceBytes: 1290102,
      checksum: 1191723393,
      samples: 2107400,
      ownedLive: 0,
    },
  },
}

// At 1024 pixels wide, 33 RGBA rows exceed the 131,072-sample Squeeze
// threshold. A shorter strip takes a different single-group search path.
const learnedStrip = {
  8: {
    1024: {
      depth: 8,
      width: 1024,
      bytes: 57665,
      referenceBytes: 73840,
      checksum: 134771742,
      samples: 135168,
      ownedLive: 0,
    },
    1025: {
      depth: 8,
      width: 1025,
      bytes: 57877,
      referenceBytes: 69527,
      checksum: 430818141,
      samples: 135300,
      ownedLive: 0,
    },
  },
  16: {
    1024: {
      depth: 16,
      width: 1024,
      bytes: 156133,
      referenceBytes: 166968,
      checksum: 2024961854,
      samples: 270336,
      ownedLive: 0,
    },
    1025: {
      depth: 16,
      width: 1025,
      bytes: 156394,
      referenceBytes: 166310,
      checksum: 499981600,
      samples: 270600,
      ownedLive: 0,
    },
  },
}
export const learnedHeight = exhaustiveJpegXl ? 257 : 33
export const learnedResults = exhaustiveJpegXl ? originalLearned : learnedStrip

// Effort 1 tries an alternate group size starting at 512². Keep that threshold.
// At 512 pixels wide, 65 RGBA rows keep effort 7 above the 131,072-sample Squeeze cutoff.
export const groupedHeight = (effort: 1 | 7) => (exhaustiveJpegXl || effort === 1 ? 512 : 65)
export const artworkSize = exhaustiveJpegXl
  ? { width: 513, height: 513 }
  : { width: 129, height: 129 }

// Node and Playwright compare the same bundled encoder against these results.
// The small streams also decode in libjxl within one 8-bit level per channel.
export const coneResult = {
  bytes: exhaustiveJpegXl ? 127948 : 2019,
  encodedChecksum: exhaustiveJpegXl ? 527620913 : 4189455507,
  decodedChecksum: exhaustiveJpegXl ? 1449741427 : 1926254425,
  callerChecksum: exhaustiveJpegXl ? 3043653419 : 585901218,
  selectedDct16Blocks: exhaustiveJpegXl ? 65532 : 272,
  xScale: 2,
  bScale: 1,
  samples: exhaustiveJpegXl ? 2057 * 2040 * 4 : 265 * 63 * 4,
  alphaError: 0,
  ownedPeak: exhaustiveJpegXl ? 48157021 : 1808493,
  ownedLive: 0,
  ownedAllocations: 0,
}

export const fineResult = {
  bytes: exhaustiveJpegXl ? 341033 : 3546,
  encodedChecksum: exhaustiveJpegXl ? 2880520180 : 1688275474,
  decodedChecksum: exhaustiveJpegXl ? 3722419263 : 1728219589,
  callerChecksum: exhaustiveJpegXl ? 2647578060 : 2348679968,
  samples: exhaustiveJpegXl ? 2049 * 2048 * 4 : 257 * 65 * 4,
  coveredRows: exhaustiveJpegXl ? 2048 : 65,
  releasedBlocks: exhaustiveJpegXl ? 2048 : 65,
  alphaError: 0,
  xScale: 0,
  bScale: 1,
  epfIterations: 0,
  lfOwnedLive: 0,
  ownedLive: 0,
  ownedAllocations: 0,
}
