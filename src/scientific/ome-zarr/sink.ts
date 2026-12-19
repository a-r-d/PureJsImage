import type { AbortOptions } from '../../abort.ts'
import type { ZarrObjectStore } from '../../zarr/core.ts'
import type { OmeZarrStackOptions, OmeZarrStackPlan } from './plan.ts'

/** A caller-owned namespace. Reject existing output on create and absent output on resume. */
export interface OmeZarrSink {
  begin(mode: 'create' | 'resume', signal?: AbortSignal): Promise<OmeZarrWriteSession>
}

/** One exclusive write attempt. Each operation must settle before the next starts. */
export interface OmeZarrWriteSession extends Pick<ZarrObjectStore, 'resolve'> {
  /** Enumerate all stored keys exactly once, without following links. */
  keys(signal?: AbortSignal): AsyncIterable<string>
  /**
   * Treat bytes as read-only and consume them before settling. Create exclusively when
   * prefixBytes is undefined. Otherwise append only the missing suffix to
   * the same previously checked object or fail if its prefix has changed.
   */
  put(
    key: string,
    bytes: Uint8Array,
    prefixBytes: number | undefined,
    signal?: AbortSignal,
  ): Promise<void>
  /** Atomically expose these exact bytes at .zgroup and release this session. */
  publish(group: Uint8Array, signal?: AbortSignal): Promise<void>
  /** Release the session. Discard only objects owned by a failed fresh write. */
  abort(discard: boolean): Promise<void>
}

export interface OmeZarrWriteProgress {
  readonly phase: 'identify' | 'write'
  readonly completed: number
  readonly total: number
  readonly key: string
}

export interface OmeZarrWriteOptions extends AbortOptions {
  readonly conversion?: Readonly<OmeZarrStackOptions>
  /** Default create cleans up. Checkpoint keeps identified partial output for explicit resume. */
  readonly mode?: 'create' | 'checkpoint' | 'resume'
  readonly onProgress?: (progress: OmeZarrWriteProgress) => void | Promise<void>
}

export interface OmeZarrWriteResult {
  readonly plan: OmeZarrStackPlan
  /** SHA-256 over the ordered 32-byte SHA-256 digests of all logical CZYX tiles. */
  readonly chunkTableSha256: string
  readonly writtenChunks: number
  readonly repairedChunks: number
  readonly reusedChunks: number
  readonly verifiedChunks: number
  readonly sourceChunkReads: number
  /** Sum of all Zarr object lengths, including the sidecar and edge padding. */
  readonly outputBytes: number
}
