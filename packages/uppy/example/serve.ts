import { startServer } from './server.ts'

const { url } = await startServer(3000)
console.log(`Open ${url} to test a local Uppy upload.`)
