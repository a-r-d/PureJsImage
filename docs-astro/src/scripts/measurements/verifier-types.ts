import type {
  MeasurementDefinition,
  MeasurementFiles,
  MeasurementSummary,
  MeasurementVerification,
} from '../../../../src/analysis/measurements/index.ts'

export type VerificationMode = MeasurementVerification['mode']

export function isMemoryBundle(files: unknown): files is MeasurementFiles {
  if (!(files instanceof Map) || files.size > 9) return false
  let size = 0
  for (const [name, bytes] of files) {
    if (typeof name !== 'string' || !(bytes instanceof Uint8Array)) return false
    size += bytes.byteLength
  }
  return size <= 64 * 1024 * 1024
}

export type BundleInput =
  | { kind: 'memory'; files: MeasurementFiles }
  | { kind: 'files'; files: readonly File[] }

export interface SourceFile {
  name: string
  file: File
}

export interface Pixel {
  x: number
  y: number
  values: (number | null)[]
  samples: number[]
  sceneClass: number | undefined
}

export interface BundleView {
  selection: MeasurementDefinition['selection']
  reader: MeasurementDefinition['reader']
  summary: MeasurementSummary
  preview: Blob
  labels: (number | null)[]
  files: { name: string; size: number; digest: string }[]
  resources: { id: string; size: number; digest: string }[]
  reads: { phase: string; bytes: number; reads: number }[]
  kernelBytes: number
  profile: string
  integrity: MeasurementVerification
  pixel: Pixel
}

export type VerifierRequest =
  | { action: 'open'; input: BundleInput }
  | { action: 'pixel'; x: number; y: number }
  | { action: 'verify'; mode: 'subset' }
  | { action: 'verify'; mode: 'original'; originals: SourceFile[] }

export type VerifierReply =
  | { action: 'ready'; view: BundleView }
  | { action: 'pixel'; pixel: Pixel }
  | { action: 'verified'; report: MeasurementVerification }
  | {
      action: 'error'
      mode: VerificationMode
      message: string
      state: 'Incomplete' | 'Failed' | 'Unavailable' | 'Unsupported version'
    }
