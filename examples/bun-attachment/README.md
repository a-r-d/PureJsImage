# purejsimage bun attachment

A standalone CLI to compress a JPEG to fit a byte limit, based on the upload recipe.

## Usage

```sh
bun build --compile cli.ts --outfile jpeg-limit
# Then:
jpeg-limit input.jpg 100000 > output.jpg
```

## Arguments

| Position | Description          |
|----------|----------------------|
| 1        | Path to input JPEG   |
| 2        | Maximum output bytes |

## Recipe

- Auto-orient (EXIF)
- Resize to fit inside 1600×1600
- Encode to JPEG targeting the byte limit with quality 90 floor at 45

## Error handling

- Invalid (non-positive) byte limit → exit 1, error on stderr
- Broken or unsupported JPEG → exit 1, error on stderr