import { postThumbnail } from '../../../thumbnail.ts'

export const runtime = 'nodejs'

export async function POST(request: Request) {
  return postThumbnail(request)
}
