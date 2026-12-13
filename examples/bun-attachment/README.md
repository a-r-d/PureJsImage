# Build a standalone JPEG attachment tool with Bun

Compile the [upload recipe](../jpeg-upload/upload.ts) into an executable.
The machine running the executable needs neither Bun nor Node.js.

## Build and run

With Node.js 24 and Bun installed, start in the repository root on Linux or macOS.

```sh
npm ci
npm ci --prefix examples/bun-attachment
out=$(mktemp -d)
bun build --compile examples/bun-attachment/cli.ts --outfile "$out/jpeg-limit"
cp docs-astro/public/assets/readme/whole-slide-viewer.jpg "$out/input.jpg"
(cd "$out" && ./jpeg-limit input.jpg 100000 > output.jpg)
```

The first argument is a JPEG path. The second is the maximum output size
in bytes. Use a different path for the output because the shell opens it
before the program reads the input.

The tool accepts up to 12,000,000 input bytes and 24 million pixels. It
applies EXIF orientation and fits the photo inside 1600 × 1600 without
enlarging it. The quality search starts at 90 and can go down to 45. If
needed, it tries a width of 640 pixels. An error sets a nonzero exit code,
writes a message to stderr and leaves stdout empty.

## Test the executable

```sh
npx --no-install tsc -p examples/bun-attachment
node examples/bun-attachment/smoke.ts
```

The test builds a fresh executable in a temporary directory, runs it there
and decodes the output with Sharp. It also tries a 500-byte limit, a broken
JPEG and a negative limit. It removes the temporary directory after the run.

On Linux x64 with Bun 1.4.0, the executable was 83,059,912 bytes. The sample
produced a 640 × 395 JPEG of 87,677 bytes under the 100,000-byte limit.
