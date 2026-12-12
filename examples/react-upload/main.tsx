import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { usePhoto } from './usePhoto.ts'

function PhotoPicker() {
  const { selection, select, result } = usePhoto()
  const { file, maxBytes } = selection
  const ready = result && 'photo' in result ? result : null
  const error = result && 'error' in result ? result.error : null

  return (
    <main>
      <p className="brand">
        PureJsImage <span>/</span> React
      </p>
      <h1>Resize a JPEG</h1>
      <p>Preview your photo before upload. Everything stays in this tab.</p>
      <div className="controls">
        <label>
          Photo
          <input
            type="file"
            accept="image/jpeg"
            aria-describedby="limits"
            onChange={(event) => select({ file: event.currentTarget.files?.[0] ?? null, maxBytes })}
          />
        </label>
        <label>
          File size limit
          <select
            value={maxBytes}
            onChange={(event) => select({ file, maxBytes: Number(event.currentTarget.value) })}
          >
            <option value="100000">100 KB</option>
            <option value="250000">250 KB</option>
            <option value="500000">500 KB</option>
          </select>
        </label>
      </div>
      <p id="limits">Input up to 12 MB and 24 megapixels. Output up to 1280 × 1280.</p>
      <output aria-live="polite">
        {ready && file ? (
          <>
            Original {file.size.toLocaleString()} bytes
            <strong>Resized {ready.photo.size.toLocaleString()} bytes</strong>
          </>
        ) : (
          (error ?? (file ? 'Resizing your photo…' : 'Choose a JPEG to see the result.'))
        )}
      </output>
      {ready && (
        <>
          <img src={ready.url} alt="Resized JPEG preview" />
          <a href={ready.url} download={ready.photo.name}>
            Save JPEG
          </a>
        </>
      )}
    </main>
  )
}

const root = document.getElementById('root')
if (root)
  createRoot(root).render(
    <StrictMode>
      <PhotoPicker />
    </StrictMode>,
  )
