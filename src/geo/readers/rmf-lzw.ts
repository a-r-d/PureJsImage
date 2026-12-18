import { invalidInput } from '../../errors.ts'

// RMF stores 12-bit dictionary addresses, most significant bits first.
// The address includes the signed byte value. Collisions follow the chain
// to its tail, then probe linearly starting 101 slots ahead.
export function rmfLzw(input: Uint8Array, length: number) {
  const prefix = new Int16Array(4096).fill(-2)
  const next = new Int16Array(4096).fill(-1)
  const last = new Uint8Array(4096)
  const first = new Uint8Array(4096)
  const sizes = new Uint16Array(4096)
  let used = 0
  function insert(parent: number, value: number) {
    const signed = (value << 24) >> 24
    const key = ((parent === -1 ? 65535 : parent) + signed) | 2048
    let slot = ((key * key) >>> 6) & 4095
    if (prefix[slot] !== -2) {
      while ((next[slot] ?? -1) >= 0) slot = next[slot] ?? 0
      const tail = slot
      slot = (slot + 101) & 4095
      while (prefix[slot] !== -2) slot = (slot + 1) & 4095
      next[tail] = slot
    }
    prefix[slot] = parent
    last[slot] = value
    first[slot] = parent === -1 ? value : (first[parent] ?? 0)
    sizes[slot] = 1 + (sizes[parent] ?? 0)
    used++
    return slot
  }
  for (let i = 0; i < 256; i++) insert(-1, i)
  const result = new Uint8Array(length)
  let previous = -1,
    offset = 0
  for (let pos = 0; pos + 1 < input.length; ) {
    const pair = ((input[pos] ?? 0) << 8) | (input[pos + 1] ?? 0)
    const code = pos % 3 === 0 ? pair >>> 4 : pair & 4095
    pos += pos % 3 === 0 ? 1 : 2
    const known = prefix[code] !== -2
    if (previous >= 0 && used < 4096) {
      const assigned = insert(previous, first[known ? code : previous] ?? 0)
      if (!known && assigned !== code) throw invalidInput('Unassigned RMF LZW code')
    } else if (!known) throw invalidInput('Invalid RMF LZW code')
    const end = offset + (sizes[code] ?? 0)
    if (end > length) throw invalidInput('Excess RMF LZW output')
    let i = end
    for (let token = code; token !== -1; token = prefix[token] ?? -1) result[--i] = last[token] ?? 0
    offset = end
    previous = code
  }
  if (offset !== length || input.length % 3 === 1) throw invalidInput('Incomplete RMF LZW tile')
  return result
}
