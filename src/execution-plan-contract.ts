import type { AbortOptions } from './abort.ts'
import type { CodecRegistry, ImageCodec } from './codec.ts'
import type { ImageLimits } from './limits.ts'
import type { PipelineOperation } from './pipeline.ts'
import type { ImageRuntime } from './runtime.ts'
import type { ImageSource } from './source.ts'

// smart-crop and variants may be loaded separately from the core browser bundle.
export const imageExecutionPlanInput = Symbol.for('purejsimage.imageExecutionPlanInput')
export const directImageExecutionPlan = Symbol('purejsimage.directImageExecutionPlan')

/** Sessions expose the same request planner that their execution path calls. */
export interface DirectImageExecutionPlanTarget<Options extends AbortOptions, Plan> {
  [directImageExecutionPlan](options: Readonly<Options>): Plan
}

export interface ImageExecutionPlanContext {
  readonly source: ImageSource
  readonly codec: ImageCodec
  readonly registry: CodecRegistry
  readonly frame: number | undefined
  readonly resolutionLevel: number | undefined
  readonly tolerantDecoding: boolean
  readonly alphaChannel: number | undefined
  readonly alphaOutput: 'preserve' | 'straight' | undefined
  readonly hdrOutput: 'encoded' | 'linear-float' | 'tone-map-srgb' | undefined
  readonly colorOutput: 'preserve' | 'srgb' | undefined
  readonly limits: ImageLimits
  readonly runtime: ImageRuntime
}

export interface ImageExecutionPlanTarget {
  [imageExecutionPlanInput](): {
    readonly context: ImageExecutionPlanContext
    readonly operations: readonly PipelineOperation[]
  }
}

export interface ExplainImageOptions extends AbortOptions {
  readonly maxWorkingBytes?: number
  /** By default the plan includes collecting a contiguous output. */
  readonly destination?: 'collect' | 'sink'
}
