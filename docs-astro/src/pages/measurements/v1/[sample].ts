import { measurementSiteSamples } from '../../../../../scripts/measurement-site-samples.ts'

export function getStaticPaths() {
  return Array.from(measurementSiteSamples(), ([sample, bytes]) => ({
    params: { sample },
    props: { bytes },
  }))
}

export function GET({
  props,
  params,
}: {
  props: { bytes: Uint8Array }
  params: { sample: string }
}): Response {
  const type = params.sample.endsWith('.json')
    ? 'application/json'
    : params.sample.endsWith('.zip')
      ? 'application/zip'
      : params.sample.endsWith('.ts')
        ? 'text/plain; charset=utf-8'
        : 'application/octet-stream'
  return new Response(new Uint8Array(props.bytes), { headers: { 'Content-Type': type } })
}
