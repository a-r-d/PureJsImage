import type {
  OmeZarrField,
  OmeZarrStackOptions,
  OmeZarrStackPlan,
} from '../../../../src/scientific/ome-zarr/index.ts'

// Reserve four 1 MiB metadata objects in the 16 MiB example sink. The ZIP
// stores an additional group marker and has its own header and count limits.
export const memoryPayloadLimit = 12 * 1024 * 1024
export const folderPayloadLimit = 512 * 1024 * 1024
export const chunkLimit = 4090

export interface StackSelection {
  readonly dataset: string
  readonly channel: number
  readonly depth: number
  readonly conversion: OmeZarrStackOptions
}

export type StackRequest =
  | { readonly action: 'open'; readonly file: File }
  | { readonly action: 'inspect'; readonly selection: StackSelection }
  | {
      readonly action: 'start'
      readonly selection: StackSelection
      readonly pause: boolean
      readonly folder?: FileSystemDirectoryHandle
    }
  | { readonly action: 'resume'; readonly file?: File }
  | { readonly action: 'cancel' | 'discard' }

export interface StackPreview {
  readonly width: number
  readonly height: number
  readonly values: Float64Array
}

export interface StackView {
  readonly dataset: string
  readonly datasets: readonly { id: string; name: string }[]
  readonly shape: string
  readonly fields: readonly OmeZarrField[]
  readonly plan?: OmeZarrStackPlan
  readonly report: boolean
  readonly allowed: boolean
  readonly preview?: StackPreview
  readonly channel: number
  readonly depth: number
  readonly reads: number
  readonly bytes: number
}

export type StackPhase = 'identify' | 'write' | 'verify'
export type StackReply =
  | { readonly status: 'inspected'; readonly view: StackView }
  | {
      readonly status: 'progress'
      readonly phase: StackPhase
      readonly completed: number
      readonly total: number
    }
  | { readonly status: 'stopped'; readonly message: string; readonly checkpoint: boolean }
  | {
      readonly status: 'finished'
      readonly bytes: number
      readonly written: number
      readonly reused: number
      readonly verified: number
      readonly sourceTiles: number
      readonly sourceBytes: number
      readonly sourceReads: number
      readonly identifyBytes: number
      readonly comparisonBytes: number
      readonly totalBytesRead: number
      readonly matches: number
      readonly elapsed: number
      readonly archive?: Uint8Array<ArrayBuffer>
    }
