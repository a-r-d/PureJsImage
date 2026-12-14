// Stream adapters can interrupt a blocked write when the caller cancels toSink().
export const sinkSignal = Symbol.for('purejsimage.sinkSignal')

export interface ImageSink {
  /** @internal */
  [sinkSignal]?(signal: AbortSignal): void
  write(chunk: Uint8Array): Promise<void>
  close(): Promise<void>
  abort(reason: unknown): Promise<void>
}

// Node can use larger compressed output pages for buffers owned by toBuffer.
export const collectedImageSinks = new WeakSet<ImageSink>()

export class Uint8ArraySink implements ImageSink {
  readonly #chunks: Uint8Array[] = []
  #closed = false

  async write(chunk: Uint8Array): Promise<void> {
    if (this.#closed) throw new Error('Cannot write to a closed sink')
    // Node Buffer.slice() is a view. The writer may immediately reuse it.
    this.#chunks.push(Uint8Array.from(chunk))
  }

  async close(): Promise<void> {
    this.#closed = true
  }

  async abort(_reason: unknown): Promise<void> {
    this.#chunks.length = 0
    this.#closed = true
  }

  toUint8Array(): Uint8Array {
    let length = 0
    for (const chunk of this.#chunks) length += chunk.byteLength
    const output = new Uint8Array(length)
    let offset = 0
    for (const chunk of this.#chunks) {
      output.set(chunk, offset)
      offset += chunk.byteLength
    }
    return output
  }
}
