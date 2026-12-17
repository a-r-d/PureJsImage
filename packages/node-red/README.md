<p align="center">
  <a href="https://purejsimage.com/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://purejsimage.com/assets/brand/purejsimage-accent-for-dark-512.png">
      <img src="https://purejsimage.com/assets/brand/purejsimage-accent-for-light-512.png" width="280" alt="PureJsImage">
    </picture>
  </a>
</p>

<p align="center">
  <a href="https://purejsimage.com/">Website</a> ·
  <a href="https://purejsimage.com/integrations/node-red/"><strong>Package guide</strong></a> ·
  <a href="https://purejsimage.com/docs/">Docs</a> ·
  <a href="https://github.com/PureJsImage/PureJsImage/tree/main/packages/node-red">Source</a>
</p>

# Process images in a Node-RED flow

Use `@purejsimage/node-red` to resize, convert or check images in a flow. Send a JPEG, PNG or WebP Buffer to **compress image** to get a JPEG of at most 100,000 bytes in `msg.payload`.

## Installation

```sh
cd ~/.node-red
npm install @purejsimage/node-red
```

If your Node-RED user directory differs, use it in place of `~/.node-red`.
Restart Node-RED and look for **PureJsImage** in the palette. Leave
`settings.js` unchanged. Use Node-RED 5.0.10 or later in the 5.x series
with Node.js 22.9 or later. The package installs PureJsImage 0.24.x or 0.25.x.

## Usage

Wire a **Read File** node set to **a single Buffer object** to **compress image**.
Leave the defaults in place. Connect a **Debug** node set to `msg.image` to see
the output dimensions, type and byte count. Use a **Catch** node to handle
photos that cannot fit.

To try this with the included flow, follow these steps.

1. Save the [sample JPEG](https://purejsimage.com/assets/readme/whole-slide-viewer.jpg) on the machine running Node-RED.
2. Choose **Import → Examples → @purejsimage/node-red → photo**. Import the flow and set **Read photo** to the full path of the JPEG.
3. Deploy, open the Debug sidebar and click **Send photo**. The sample produced a 640 × 395 JPEG of 87,677 bytes in our test. The flow reads the photo and displays the result without saving a file.
4. Set **Output bytes** on **Prepare JPEG** to 1 and redeploy. Send the photo again to see the error in **Reason**.

## Nodes and settings

Each node accepts one still image in `msg.payload`. It sends a Buffer and
sets `msg.image` with `width`, `height`, `format`, `mimeType` and `bytes`.
Other message properties pass through.

| Palette node | Behavior |
| --- | --- |
| read image info | Read dimensions, orientation and alpha information. Keep the original Buffer. |
| validate image | Decode every row, keep the original Buffer and add `validated: true` and `averageColor` to the image info. |
| resize / convert | Fit inside a box, crop around the center or keep the original dimensions. Output JPEG, WebP or PNG. |
| compress image | Try JPEG or WebP quality levels until the file fits. Report the selected quality and attempt count. |

Both inspection nodes report stored dimensions before EXIF rotation.
`hasAlpha` indicates an alpha channel and `orientation` defaults to 1.
Use **validate image** to check compressed data before saving original
uploads. It reports an opacity-weighted RGB mean in `averageColor` with
`r`, `g` and `b` values from 0 to 255.

Both output nodes apply EXIF orientation and resize without enlarging.
They set `msg.image.inputBytes` and write a new image without EXIF.
JPEG flattens transparency onto white. Choose WebP or PNG to keep transparency.

| Editor setting | Default | When to change it |
| --- | --- | --- |
| Input limits (`maxInputBytes`, `maxPixels`) | 10,000,000 bytes and 20,000,000 pixels | Lower these for smaller devices. Each node checks both limits. |
| Width and height (`maxWidth`, `maxHeight`) | 1600 × 1600 pixels | Set the output box for either output node. |
| Format (`format`) | `jpeg` | Choose `webp` on either output node or `png` on **resize / convert**. |
| Sizing (`fit`) | `inside` | In **resize / convert**, choose `cover` for a center crop or `original` to ignore the box. |
| Quality (`quality`) | 90 | In **resize / convert**, choose 1 to 100 for JPEG or WebP. PNG is lossless. |
| Output bytes (`maxBytes`) | 100,000 | Set the file size limit for **compress image**, before Base64 or multipart wrapping. |
| Min quality (`minQuality`) | 45 | **compress image** starts at quality 90. Choose a minimum from 1 to 90. |
| Fallback px (`fallbackWidth`) | 640 pixels | If the first size is too large, **compress image** can retry at this width when smaller. Set 0 to disable the retry. |

Use whole numbers for numeric fields. **compress image** tries at most ten
encodes across both sizes. Read `maxBytes`, `quality` and `attempts` on
`msg.image` to see how it met the limit.

## Save a camera thumbnail

Wire the camera's Buffer output to **resize / convert**. Choose
**Center crop to fit**, set both dimensions to 320 and select **WebP**.
Connect the output to a **Write File** node with its own destination such as
`/var/tmp/preview.webp` and choose overwrite. Check the actual dimensions
in `msg.image` for small inputs. Set the destination explicitly because
`msg.filename` can still point to the original file.

## Handle errors and memory limits

Wire **Catch** to a **Debug** node set to `msg.error.message`. A failed
image produces no success message. Check for `LIMIT_EXCEEDED` when the
input is too big, contains multiple frames or cannot fit the requested
budget. This includes multi-picture JPEGs with MPF metadata, such as
Ultra HDR photos. For `INVALID_INPUT`, check that the upstream node sends
one complete Buffer and that all settings are valid. Paths and Base64
strings fail.

The source Buffer already exists when a message arrives. Limit file sizes
upstream too. Validation consumes rows without collecting an extra output
bitmap. Some decoders still retain full-frame data. Compression can cache
up to 8 MiB of rendered samples per message. Limit the rate of large
uploads because concurrent messages add memory and CPU work runs in the
Node-RED process.

## Move from a Function node

If you use the [JPEG helper](https://purejsimage.com/guides/node-red/),
replace **Fit JPEG** with **compress image** and read `msg.image` in place
of `msg.photo`. Replace the second wire with **Catch**. Set the byte
limit in the editor. The new node ignores `msg.maxBytes`. Keep a Function
node with the core package if each message needs a different limit,
custom crop coordinates or a watermark.
