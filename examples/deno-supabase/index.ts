import { createHandler } from './handler.ts'

const keys: unknown = JSON.parse(Deno.env.get('SUPABASE_PUBLISHABLE_KEYS') ?? '{}')
if (!keys || typeof keys !== 'object' || !('default' in keys) || typeof keys.default !== 'string') {
  throw new Error('Missing default publishable key')
}
Deno.serve(createHandler(Deno.env.get('SUPABASE_URL') ?? '', keys.default))
