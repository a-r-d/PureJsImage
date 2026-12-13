import { docsVersion } from '../../data/docs/catalog.ts'
import { problemIndex } from '../../data/troubleshooting/index.ts'
export const prerender = true
export function GET(): Response {
  return Response.json({ version: docsVersion, problems: problemIndex })
}
