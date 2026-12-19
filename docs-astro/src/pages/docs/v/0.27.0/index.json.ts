import { reference } from '../../../../data/docs/markdown.ts'

export const prerender = true
export function GET(): Response {
  return Response.json(reference(true))
}
