# Fit a JPEG into 100,000 bytes in Node-RED

The [Node-RED guide](https://purejsimage.com/guides/node-red/) includes the
flow, the helper and a sample image. The example runs locally on Node.js 24.
We tested Node-RED 5.0.10 and PureJsImage 0.22.0.

## Import the flow

1. Copy [fit-jpeg.mts](./fit-jpeg.mts) beside your Node-RED `settings.js`.
   Run `npm install --ignore-scripts purejsimage@0.22.0` in that directory.
2. Add `fitJpeg: require('./fit-jpeg.mts').fitJpeg,` inside the existing
   [functionGlobalContext](https://nodered.org/docs/user-guide/writing-functions#loading-additional-modules)
   object in `settings.js`. Restart Node-RED.
3. Use **Import** in the editor to load [flow.json](./flow.json).
   Set **Read JPEG** to the full path of the
   [sample JPEG](../../docs-astro/public/assets/readme/whole-slide-viewer.jpg)
   on the Node-RED host. Deploy and open the Debug sidebar.
4. Click **100,000 bytes**. The sample gives a 640 × 395 JPEG of 87,677 bytes.
   Click **1 byte** to see `LIMIT_EXCEEDED`.

The first output of **Fit JPEG** sends the JPEG Buffer in `msg.payload` and
details in `msg.photo`. The second sends an error code in `msg.payload`.
You can wire your own JPEG Buffer into **Fit JPEG**. Set `msg.maxBytes`
to a whole number from 1 to 100,000 or omit it for the 100,000-byte default.

The file node reads the full file into memory. Use a small local photo.
The helper rejects files over 2,000,000 bytes or 4,000,000 pixels.
The flow has no upload or file output.

## Run the integration test

From the PureJsImage checkout, with Node.js 24 installed, run

```sh
cd examples/node-red
npm install --ignore-scripts
npm test
```

The test starts Node-RED with a temporary user directory, no listening
port and external Function modules disabled. It triggers both Inject nodes,
checks both Debug messages and decodes the JPEG. It leaves your existing
Node-RED installation alone.
