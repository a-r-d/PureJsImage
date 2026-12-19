import { isDedicatedWorkerMessage } from '../worker-message.ts'
import type { SpectralCommand } from './spectral-model.ts'

// Keep the shared reader registry in a module. In WebKit a lazy reader
// importing the worker entry evaluates that entry a second time and loses
// the association between a dataset and its native spectral access methods.
const runtime = import('./spectral-runtime.ts')
globalThis.addEventListener('message', (event: MessageEvent<SpectralCommand>) => {
  if (!isDedicatedWorkerMessage(event)) return
  void runtime
    .then((module) => module.receive(event.data))
    .catch((error) => globalThis.reportError(error))
})
