import type { EncodeRequest } from './codec.ts'
import type { Av1SequenceHeader } from './codecs/av1.ts'
import type { SamplePlane } from './codecs/av1-encode-lossless.ts'
import type { Av1Frame } from './codecs/av1-frame.ts'
import type { Av1DecodedFrame } from './codecs/av1-intra.ts'
import type { AvifLosslessTile, EncodedAvifFrame } from './codecs/avif-encode.ts'
import type { JpegXlDecodeJob } from './codecs/jpegxl-parallel-decode.ts'
import type { JpegXlEncodeJob } from './codecs/jpegxl-parallel-encode.ts'
import type { JpegXlLossyJob } from './codecs/jpegxl-parallel-lossy.ts'
import type { JpegXlModularJob } from './codecs/jpegxl-parallel-modular.ts'
import type { ImageSink } from './sink.ts'

export interface TemporaryStore {
  read(position: number, target: Uint8Array): Promise<void>
  write(position: number, data: Uint8Array): Promise<void>
  close(): Promise<void>
}

export interface TemporaryStoreOptions {
  readonly expectedBytes: number
  readonly prefix: string
  /** Hard cap on an in-memory fallback, including recovery after file failure. */
  readonly maxMemoryBytes?: number
}

type DeflateWriteDone = (error?: Error | null) => void

/** Gather queued input. The first write is always submitted individually. */
export interface DeflateInputBatch {
  /** The whole input fits within one non-flushing compression block. */
  readonly singleBlock: boolean
  write(
    entries: readonly { readonly chunk: Uint8Array }[],
    submit: (bytes: Uint8Array, done: DeflateWriteDone) => void,
    done: DeflateWriteDone,
  ): void
}

export interface DeflateOptions {
  readonly level: number
  readonly strategy: 'default' | 'rle'
}

export interface DeflateEncoder {
  /** Scratch for the next write, if available. The producer discards the view after writing. */
  inputBuffer?(length: number): Uint8Array | undefined
  /** Optional writer for input blocks the producer will not touch again after writing. */
  readonly ownedInput?: DeflateEncoder
  write(data: Uint8Array): Promise<void>
  finish(): Promise<void>
  abort(reason: unknown): Promise<void>
}

export type AvifGridWorkerOptions = Pick<
  EncodeRequest,
  'width' | 'height' | 'pixelFormat' | 'limits' | 'options'
>

export interface AvifGridWorker {
  /** A failed worker leaves the original packed cell available for local encoding. */
  encode(pixels: Uint8Array): Promise<EncodedAvifFrame | undefined>
  close(): Promise<void>
}

export interface AvifDecodeCell {
  readonly sequence: Av1SequenceHeader
  readonly frame: Av1Frame
}

export interface AvifDecodeWorker {
  decode(cells: readonly AvifDecodeCell[]): Promise<readonly Av1DecodedFrame[] | undefined>
  close(): Promise<void>
}

export interface AvifAlphaWorkerOptions {
  readonly yStride: number
  readonly paddedHeight: number
  readonly midpoint: number
  readonly predict: boolean
}

export interface AvifAlphaWorker {
  encodeBand(top: number, rows: number): void
  finish(signal?: AbortSignal): Promise<Uint8Array>
  close(): Promise<void>
}

export type JpegXlJob = JpegXlEncodeJob | JpegXlDecodeJob | JpegXlLossyJob | JpegXlModularJob

export interface JpegXlWorker {
  run(
    job: JpegXlJob,
    transfer: ArrayBuffer[],
    signal?: AbortSignal,
  ): Promise<Uint8Array | undefined>
  close(): Promise<void>
}

export interface ImageRuntime {
  createJpegXlWorker?(): Promise<JpegXlWorker | undefined>
  availableParallelism?(): number
  createAvifGridWorker?(options: AvifGridWorkerOptions): Promise<AvifGridWorker | undefined>
  createAvifDecodeWorker?(): Promise<AvifDecodeWorker | undefined>
  createAvifAlphaWorker?(
    options: AvifAlphaWorkerOptions,
    band: SamplePlane,
    fallback: AvifLosslessTile,
  ): Promise<AvifAlphaWorker | undefined>
  createTemporaryStore(options: TemporaryStoreOptions): Promise<TemporaryStore>
  createDeflateEncoder(
    options: DeflateOptions,
    onData: (chunk: Uint8Array) => Promise<void>,
    inputBlockBytes?: number,
    buffering?: DeflateInputBatch,
    /** Receive larger native output pages and restore the original sink boundaries. */
    framedOutput?: (output: Uint8Array) => Promise<void>,
  ): DeflateEncoder
  createParallelDeflateEncoder?(
    options: DeflateOptions,
    onData: (chunk: Uint8Array) => Promise<void>,
    threads: number,
    inputBytes: number,
  ): Promise<DeflateEncoder | undefined>
  deflate(data: Uint8Array, options: DeflateOptions): Promise<Uint8Array>
}

export interface CollectedOutput<Output extends Uint8Array> {
  readonly sink: ImageSink
  result(): Output
}
