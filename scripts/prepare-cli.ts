import { chmod } from 'node:fs/promises'
import packageJson from '../package.json' with { type: 'json' }

// tsc preserves the shebang but emits a regular, non-executable file.
await chmod(packageJson.bin.purejsimage, 0o755)
