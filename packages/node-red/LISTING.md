# Node-RED Flow Library submission

The [packaging guide](https://nodered.org/docs/creating-nodes/packaging)
accepts a scoped name. Node-RED 5 loads the default initializer in
`dist/index.js` and reads `dist/index.html` for its
[editor forms and help](https://nodered.org/docs/creating-nodes/node-html).
Each [runtime listener](https://nodered.org/docs/creating-nodes/node-js)
reports errors with `done(error)` so flows can use Catch.

1. Confirm the README, node version range, `node-red` keyword and node file
   mapping in the selected tarball. Verify local discovery, flow execution,
   editor controls and the shipped help with `npm run integrations:check`.
   Verify that Import → Examples lists the read-only photo flow.
2. Wait for Aaron Decker to publish the approved public npm release and
   verify installation in a new Node-RED user directory.
3. With separate submission approval, enter `@purejsimage/node-red` in
   [Add a node](https://flows.nodered.org/add/node). Check the listing,
   then check Manage Palette discovery and installation separately.
