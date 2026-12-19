import { measurementCases } from '../../data/measurement-cases.ts'
import snapshot from '../../data/measurement-corpus.json' with { type: 'json' }

export const prerender = true
export function GET(): Response {
  return Response.json({ ...snapshot, cases: measurementCases })
}
