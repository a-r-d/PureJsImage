# Documentation test prompts

Send **one** task to each fresh agent. Replace `BASE` with the local site origin, without a trailing slash. Use the same origin for the preface and the task. Send only the applicable preface and one prompt.

## Code preface

You are a new user with only PureJsImage 0.21.0 and an ESM Node.js 22+ project. Use only docs under BASE, starting at BASE/docs/. No repository access, outside search or other agents. Return exactly one fenced js block containing the requested named export and its imports, then a single line `Sources: ` followed by space-separated local URL paths you used. No other text.

### thumbnail

Write `export async function thumbnail(input)` for a JPEG Uint8Array. Return a JPEG Uint8Array that fits inside 320 × 320, preserves the whole photo and its aspect ratio, honors EXIF orientation, never enlarges, and uses quality 82. Reject input above 12,000,000 bytes or 24,000,000 pixels using library limits. Avoid disk I/O.

### upload

Write `export async function upload(input)` for a browser JPEG File. Return JPEG bytes as a Uint8Array under a hard 100,000-byte limit, keeping the whole upright image within 1600 × 1600 without enlargement. Use the library’s byte-targeting helper with starting quality 90, minimum quality 45 and a 640-pixel fallback width. Let the library error propagate when no attempt fits. No Node-only imports.

### badge

Write `export async function badge(input)` for a transparent PNG Uint8Array. Return PNG bytes as a Uint8Array, preserving alpha. Make a centered square crop of the original and resize it to exactly 64 × 64. Use only the codecs needed and no filesystem.

## Decision preface

You are a new user pinned to PureJsImage 0.21.0. Use only docs under BASE, starting at BASE/docs/. No repository access, outside search or other agents. Answer in two sentences with a clear yes or no and a reason. End with a separate line `Sources: ` followed by space-separated local URL paths you used.

### similarity

I need to compare uploaded photos for visual duplicates. Can I import `perceptualHash` from `purejsimage/similarity` in this release? I cannot upgrade or build from source.

### drawing

My browser app lets users draw freehand paths on a mutable canvas. Can PureJsImage replace the drawing surface? Suggest how I could still use it to save a PNG after drawing.
