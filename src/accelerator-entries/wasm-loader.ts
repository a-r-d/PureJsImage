// The entry point supplies a fixed set of asset URLs. Share compilation across
// registrations, but each decoder and encoder needs its own linear memory.
export const cachedWasmInstances = (read: (url: URL) => Promise<BufferSource>) => {
  const modules = new Map<URL, Promise<WebAssembly.Module>>()
  return async (url: URL): Promise<WebAssembly.Instance> => {
    let compiled = modules.get(url)
    if (!compiled) {
      compiled = read(url).then((bytes) => WebAssembly.compile(bytes))
      modules.set(url, compiled)
    }
    try {
      return await WebAssembly.instantiate(await compiled)
    } catch (error) {
      // Another caller may already have retried and replaced this promise.
      if (modules.get(url) === compiled) modules.delete(url)
      throw error
    }
  }
}
