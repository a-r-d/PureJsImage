import type { StackedFrame } from '../../../src/scientific/astronomy/stack.ts'
import { encodeFits } from '../../../src/scientific/writers/fits.ts'
import { runStack, type StackReply, type StackRequest } from './sky-stack-compute.ts'
import { isDedicatedWorkerMessage } from './worker-message.ts'

let output: StackedFrame | undefined
const send = (reply: StackReply, transfer: ArrayBuffer[] = []) =>
  self.postMessage(reply, { transfer })
self.onmessage = async (event: MessageEvent<StackRequest | 'save'>) => {
  if (!isDedicatedWorkerMessage(event)) return
  try {
    if (event.data === 'save') {
      if (!output) throw new Error('No stack available.')
      const dimensions = [output.width, output.height]
      const file = await encodeFits({
        dimensions,
        values: output.data,
        history: ['PureJsImage stack. No WCS or instrument calibration supplied.'],
        extensions: [
          { dimensions, values: output.coverage, header: { EXTNAME: 'COVERAGE' } },
          { dimensions, values: output.rejected, header: { EXTNAME: 'REJECTED' } },
          { dimensions, values: output.invalid, header: { EXTNAME: 'INVALID' } },
        ],
      })
      send({ kind: 'file', file }, [file.buffer])
      return
    }
    const { result, stack } = await runStack(event.data, (message) =>
      send({ kind: 'progress', message }),
    )
    output = stack
    send({ kind: 'result', result }, [
      result.rgba.buffer,
      result.rejected.buffer,
      ...result.exposures.map((frame) => frame.rgba.buffer),
    ])
  } catch (error) {
    send({
      kind: 'error',
      message: error instanceof Error ? error.message : 'Unable to combine the exposures.',
    })
  }
}
