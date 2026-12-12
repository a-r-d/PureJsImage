import { useEffect, useState } from 'react'

interface Selection {
  file: File | null
  maxBytes: number
}

type Result = { photo: File; url: string } | { error: string }

export function usePhoto() {
  const [{ selection, result }, setState] = useState<{ selection: Selection; result?: Result }>({
    selection: { file: null, maxBytes: 100_000 },
  })

  useEffect(() => {
    if (!selection.file) return
    function finish(result: Result) {
      setState((current) => (current.selection === selection ? { selection, result } : current))
    }

    let worker: Worker
    let url: string | undefined
    const unavailable = 'Cannot start the image worker. Try reloading the page.'
    try {
      worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
    } catch {
      finish({ error: unavailable })
      return
    }
    worker.onmessage = ({ data }: MessageEvent<unknown>) => {
      worker.terminate()
      if (data instanceof File) {
        url = URL.createObjectURL(data)
        finish({ photo: data, url })
      } else {
        finish({ error: typeof data === 'string' ? data : unavailable })
      }
    }
    worker.onerror = () => {
      worker.terminate()
      finish({ error: unavailable })
    }
    worker.postMessage(selection)
    return () => {
      worker.onmessage = worker.onerror = null
      worker.terminate()
      if (url) URL.revokeObjectURL(url)
    }
  }, [selection])

  function select(next: Selection) {
    setState({ selection: next })
  }

  return { selection, select, result }
}
