import { type ImageSource, MemorySource } from '../src/source.ts'

// Match Node Buffer.slice() in browsers without importing Node code.
class SharedBytes extends Uint8Array<ArrayBuffer> {
  override slice(start?: number, end?: number) {
    return this.subarray(start, end)
  }
}

/** Invalidate the previous view and return the next one in the same storage. */
export function reusedSource(
  bytes: Uint8Array,
  scratch: Uint8Array = new SharedBytes(new ArrayBuffer(bytes.length)),
): ImageSource {
  return {
    size: bytes.length,
    async read(offset, length) {
      scratch.fill(0)
      const input = bytes.subarray(offset, offset + length)
      scratch.set(input)
      return scratch.subarray(0, input.length)
    },
  }
}

/**
 * Enforces the weakest supported ImageSource buffer lifetime: each read gets a
 * fresh buffer and the preceding buffer becomes invalid as the next read starts.
 */
export class HostileSource implements ImageSource {
  readonly size: number
  readonly #source: MemorySource
  #previous: Uint8Array | undefined

  constructor(input: Uint8Array) {
    this.#source = new MemorySource(Uint8Array.from(input))
    this.size = input.byteLength
  }

  async read(offset: number, length: number): Promise<Uint8Array> {
    this.#previous?.fill(0)
    const output = (await this.#source.read(offset, length)).slice()
    this.#previous = output
    return output
  }
}
