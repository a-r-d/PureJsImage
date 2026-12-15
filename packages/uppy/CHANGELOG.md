# @purejsimage/uppy changelog

## Unreleased

## 0.1.0 - 2026-12-15

- Compress local JPEGs before Uppy uploads. With no options, start at quality
  75 and fit the result in 500,000 bytes. Set input and output limits separately.
- Reuse encoded files on retry and cancel active work when files are removed.
- Run the encoder in an optional dedicated worker.
