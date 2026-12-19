// Dedicated-worker messages use an empty origin and a null source. Window-origin
// checks do not apply to this private channel; reject synthetic events as well.
export const isDedicatedWorkerMessage = (
  event: Pick<MessageEvent<unknown>, 'isTrusted' | 'origin' | 'source'>,
): boolean => event.isTrusted && event.origin === '' && event.source === null

// Keep the listener in a small entry module. When a lazy codec imports shared
// code from the entry, WebKit can evaluate it again, adding a second listener
// with an empty session and a different ImageError constructor.
export function startWorker<T>(runtime: Promise<{ receive(value: T): void | Promise<void> }>) {
  globalThis.addEventListener('message', (event: MessageEvent<T>) => {
    if (!isDedicatedWorkerMessage(event)) return
    void runtime
      .then((module) => module.receive(event.data))
      .catch((error) => globalThis.reportError(error))
  })
}
