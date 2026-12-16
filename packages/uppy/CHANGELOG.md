# @purejsimage/uppy changelog

## Unreleased

## 0.1.2 - 2026-12-16

- Support PureJsImage 0.25.x while keeping support for 0.24.x.

## 0.1.1 - 2026-12-15

- Add the PureJsImage logo and links to the package guide and API. Update npm search keywords.

## 0.1.0 - 2026-12-15

- Compress local JPEGs before Uppy uploads. With no options, start at quality
  75 and fit the result in 500,000 bytes. Set input and output limits separately.
- Reuse encoded files on retry and cancel active work when files are removed.
- Run the encoder in an optional dedicated worker.
