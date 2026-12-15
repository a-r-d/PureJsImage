// Raw codestream from PureJsImage's pre-fix XYB encoder for solid 8×8 RGBA (64, 128, 192, 173),
// sRGB, intensityTarget 200, distance 1, effort 3. FFmpeg 7.1.5 with libjxl 0.11.2 decodes
// every pixel to R 72–73, G 143–144, B 213–214 and A 173 (`-c:v libjxl -i input.jxl -f rawvideo -pix_fmt rgba -`).
export const jpegxlIntensity200 = Uint8Array.from(
  atob(
    '/wo4AA4IYENxA6QFAAAAgOAbSIAAABQDAEAAQABA/v9oAAAoAAAAVVVVqaqqCgAAAB5AwBIBSoUKESAWUFVVVf//CAAAAAAMAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAMAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAwMAiEaBUqOCJpQA/9HMzg5Y5u+3cPohKBAA=',
  ),
  (char) => char.charCodeAt(0),
)
