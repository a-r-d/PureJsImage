# @purejsimage/express changelog

## Unreleased

## 0.1.2 - 2026-12-16

- Support PureJsImage 0.25.x while keeping support for 0.24.x.

## 0.1.1 - 2026-12-15

- Add the PureJsImage logo and links to the package guide and API. Update npm search keywords.

## 0.1.0 - 2026-12-15

- Validate JPEG, PNG and WebP upload headers or decode every row.
- Read raw request bodies, binary buffers and single in-memory Multer files.
- Orient, crop, resize and convert uploads. Set a JPEG or WebP byte budget and return the result to an Express handler or send it directly.
- Default to WebP at quality 80, fitting uploads inside 1600 × 1600 without enlargement. Use `resize: false` to keep the original dimensions.
