const mask64 = (1n << 64n) - 1n
const prime1 = 11_400_714_785_074_694_791n
const prime2 = 14_029_467_366_897_019_727n
const prime3 = 1_609_587_929_392_839_161n
const prime4 = 9_650_029_242_287_828_579n
const prime5 = 2_870_177_450_012_600_261n

const rotateLeft = (value: bigint, bits: bigint): bigint =>
  ((value << bits) | (value >> (64n - bits))) & mask64

const read64Le = (data: Uint8Array, offset: number): bigint => {
  let value = 0n
  for (let index = 0; index < 8; index += 1) {
    value |= BigInt(data[offset + index] ?? 0) << BigInt(index * 8)
  }
  return value
}

const read32Le = (data: Uint8Array, offset: number): bigint =>
  BigInt(
    ((data[offset] ?? 0) |
      ((data[offset + 1] ?? 0) << 8) |
      ((data[offset + 2] ?? 0) << 16) |
      ((data[offset + 3] ?? 0) << 24)) >>>
      0,
  )

const round = (accumulator: bigint, lane: bigint): bigint =>
  (rotateLeft((accumulator + lane * prime2) & mask64, 31n) * prime1) & mask64

const mergeRound = (accumulator: bigint, lane: bigint): bigint => {
  const mixed = accumulator ^ round(0n, lane)
  return (mixed * prime1 + prime4) & mask64
}

// Split both prime low words into 16-bit halves. Floor the lower
// partial sum divided by 2^16 before adding the upper partial, so all
// intermediate integer operations remain exact in binary64.
const highWord = (x: number, prime: number, add: number): number => {
  const carry = Math.floor((x * (prime & 65535) + add) / 65536)
  return Math.floor((x * (prime >>> 16) + carry) / 65536)
}

const bulkLanes = (data: Uint8Array): readonly bigint[] => {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const lanes = [(prime1 + prime2) & mask64, prime2, 0n, -prime1 & mask64]
  const low = Uint32Array.from(lanes, (x) => Number(x & 0xffff_ffffn))
  const high = Uint32Array.from(lanes, (x) => Number(x >> 32n))
  // Each 64-bit product needs only the low words of the two cross terms.
  const p1 = 0x85ebca87
  const q1 = 0x9e3779b1
  const p2 = 0x27d4eb4f
  const q2 = 0xc2b2ae3d
  const limit = data.byteLength - 32
  for (let offset = 0; offset <= limit; offset += 32) {
    for (let lane = 0; lane < 4; lane++) {
      const pos = offset + lane * 8
      const x = view.getUint32(pos, true)
      const y = view.getUint32(pos + 4, true)
      const acc = low[lane] ?? 0
      const a = (Math.imul(x, p2) + acc) >>> 0
      const carry = highWord(x, p2, acc)
      const b = ((high[lane] ?? 0) + Math.imul(y, p2) + Math.imul(x, q2) + carry) >>> 0
      // Rotate the pair left by 31 bits.
      const u = ((a << 31) | (b >>> 1)) >>> 0
      const v = (b << 31) | (a >>> 1)
      const result = Math.imul(u, p1) >>> 0
      low[lane] = result
      high[lane] = Math.imul(v, p1) + Math.imul(u, q1) + highWord(u, p1, 0)
    }
  }
  for (let i = 0; i < 4; i++) {
    lanes[i] = (BigInt(high[i] ?? 0) << 32n) | BigInt(low[i] ?? 0)
  }
  return lanes
}

export const xxhash64Low32 = (data: Uint8Array): number => {
  let offset = 0
  let hash: bigint
  if (data.byteLength >= 32) {
    const [lane1 = 0n, lane2 = 0n, lane3 = 0n, lane4 = 0n] = bulkLanes(data)
    offset = data.byteLength - (data.byteLength % 32)
    hash =
      (rotateLeft(lane1, 1n) +
        rotateLeft(lane2, 7n) +
        rotateLeft(lane3, 12n) +
        rotateLeft(lane4, 18n)) &
      mask64
    hash = mergeRound(hash, lane1)
    hash = mergeRound(hash, lane2)
    hash = mergeRound(hash, lane3)
    hash = mergeRound(hash, lane4)
  } else {
    hash = prime5
  }

  hash = (hash + BigInt(data.byteLength)) & mask64
  while (offset + 8 <= data.byteLength) {
    const lane = round(0n, read64Le(data, offset))
    hash ^= lane
    hash = (rotateLeft(hash, 27n) * prime1 + prime4) & mask64
    offset += 8
  }
  if (offset + 4 <= data.byteLength) {
    hash = (hash ^ (read32Le(data, offset) * prime1)) & mask64
    hash = (rotateLeft(hash, 23n) * prime2 + prime3) & mask64
    offset += 4
  }
  while (offset < data.byteLength) {
    hash = (hash ^ (BigInt(data[offset] ?? 0) * prime5)) & mask64
    hash = (rotateLeft(hash, 11n) * prime1) & mask64
    offset += 1
  }

  hash ^= hash >> 33n
  hash = (hash * prime2) & mask64
  hash ^= hash >> 29n
  hash = (hash * prime3) & mask64
  hash ^= hash >> 32n
  return Number(hash & 0xffff_ffffn) >>> 0
}
