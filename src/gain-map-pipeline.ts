import type { ExecutionContext, executePipeline } from './executor.ts'
import type { PipelineOperation } from './pipeline.ts'

/** Internal capability of a decoder with an embedded gain map. */
export const prepareGainMap = Symbol()
export const encodedGainMap = Symbol()

export interface GainMapPayload {
  readonly header: Uint8Array
  readonly codestream: Uint8Array
}

export type PrepareGainMap = (
  context: ExecutionContext,
  operations: readonly PipelineOperation[],
  width: number,
  height: number,
  run: typeof executePipeline,
  signal?: AbortSignal,
) => Promise<GainMapPayload | undefined>

export interface GainMapSource {
  readonly [prepareGainMap]?: PrepareGainMap
}
