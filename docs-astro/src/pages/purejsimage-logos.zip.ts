/// <reference types="astro/client" />
import { publicDir } from 'astro:config/server'
import { readdir, readFile } from 'node:fs/promises'
import { arrayBuffer } from 'node:stream/consumers'
import { ZipArchive } from 'archiver'

export const prerender = true

export async function GET(): Promise<Response> {
  const folder = new URL('assets/brand/', publicDir)
  const archive = new ZipArchive({ store: true })
  const files = (await readdir(folder)).filter((name) => name.endsWith('.png')).sort()
  const animations = (await readdir(new URL('animated/', folder)))
    .filter((name) => /\.(gif|webp|png)$/u.test(name))
    .sort()
    .map((name) => `animated/${name}`)
  for (const name of [...files, ...animations, '../readme/brand-mark.svg']) {
    archive.append(await readFile(new URL(name, folder)), {
      name: name.endsWith('.svg') ? 'purejsimage.svg' : name,
      date: new Date('1980-01-01T00:00:00Z'),
    })
  }
  const [bytes] = await Promise.all([arrayBuffer(archive), archive.finalize()])
  return new Response(bytes, { headers: { 'Content-Type': 'application/zip' } })
}
