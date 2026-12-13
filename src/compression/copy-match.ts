/**
 * Callers validate distance and reserve the whole match before entering.
 * At position p, byte p+i repeats p-distance+(i % distance). After copying
 * k bytes, distance+k initialized bytes are available at the same source.
 * Each full copy doubles that span without reading unwritten output.
 */
export const copyMatch = (
  buffer: Uint8Array,
  written: number,
  offset: number,
  count: number,
): void => {
  if (count < 32) {
    for (let i = 0; i < count; i++) buffer[written + i] = buffer[written + i - offset] ?? 0
  } else if (offset === 1) {
    buffer.fill(buffer[written - 1] ?? 0, written, written + count)
  } else {
    const source = written - offset
    let done = 0
    while (done < count) {
      const span = Math.min(offset + done, count - done)
      buffer.copyWithin(written + done, source, source + span)
      done += span
    }
  }
}
