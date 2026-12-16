import { type BoundedXmlElement, parseBoundedXml } from './xmp-xml.ts'

export const maxOrientationPacketBytes = 65536

const rdf = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#'
const tiff = 'http://ns.adobe.com/tiff/1.0/'

/** Read only simple TIFF orientation properties of the image itself. */
export function xmpOrientation(packet: Uint8Array): number | undefined {
  let root: BoundedXmlElement
  try {
    root = parseBoundedXml(packet, { maxBytes: maxOrientationPacketBytes, maxElements: 2048 })
  } catch {
    // Optional metadata must not make an otherwise readable image fail.
    return
  }
  const wrapped = root.namespace === 'adobe:ns:meta/' && root.localName === 'xmpmeta'
  if (wrapped && (root.children.length !== 1 || root.text.trim())) return
  const graph = wrapped ? root.children[0] : root
  if (graph?.namespace !== rdf || graph.localName !== 'RDF' || graph.text.trim()) return

  let orientation: number | undefined
  function accept(value: string) {
    const digit = value.trim()
    if (!/^[1-8]$/.test(digit)) return false
    if (orientation !== undefined && orientation !== Number(digit)) return false
    orientation = Number(digit)
    return true
  }

  // Nested descriptions (including thumbnails) and named RDF subjects describe
  // other resources. Never use their orientation to transform the main image.
  for (const description of graph.children) {
    if (description.namespace !== rdf || description.localName !== 'Description') continue
    if (
      description.attributes.some(
        ({ namespace, localName, value }) =>
          namespace === rdf &&
          ((localName === 'about' && value !== '') || localName === 'ID' || localName === 'nodeID'),
      )
    )
      continue
    if (description.text.trim()) return
    for (const { namespace, localName, value } of description.attributes)
      if (namespace === tiff && localName === 'Orientation' && !accept(value)) return
    for (const child of description.children) {
      if (child.namespace !== tiff || child.localName !== 'Orientation') continue
      if (child.children.length || !accept(child.text)) return
    }
  }
  return orientation
}
