// Shared by the Node slow tier and Playwright. Each runtime executes the encoder once
// against the same full result. Recheck all four runtimes before updating a reference.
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

export const lumaResults = [
  { ...luma, bytes: 63675, encodedChecksum: 2023844348, peak: 6670070, groupHits: 0 },
  { ...median, groupHits: 1 },
  { ...median, groupHits: 5981 },
]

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

export const learnedResults = {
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
