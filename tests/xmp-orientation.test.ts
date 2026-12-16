import { expect, it } from 'vitest'
import { maxOrientationPacketBytes, xmpOrientation } from '../src/xmp-orientation.ts'

const encode = (xml: string) => new TextEncoder().encode(xml)
const tiff = 'http://ns.adobe.com/tiff/1.0/'
const graph = (body: string) =>
  `<r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns:p="${tiff}">${body}</r:RDF>`
const read = (body: string) => xmpOrientation(encode(graph(body)))

it('reads the same orientation from an RDF attribute or a nested TIFF property', () => {
  for (let i = 1; i <= 8; i++) {
    const attribute = graph(`<r:Description r:about="" p:Orientation="${i}"/>`)
    expect(
      xmpOrientation(
        encode(`<?xpacket begin=""?><x:xmpmeta xmlns:x="adobe:ns:meta/">
      ${attribute}</x:xmpmeta><?xpacket end="w"?>`),
      ),
    ).toBe(i)
    expect(
      read(`<r:Description><Orientation xmlns="${tiff}"> ${i} </Orientation></r:Description>`),
    ).toBe(i)
  }
  expect(
    read(`<r:Description xmlns:tiff="${tiff}" tiff:Orientation="6">
    <p:Orientation>&#54;</p:Orientation></r:Description>`),
  ).toBe(6)
})

it('reads orientation alongside localized titles using the implicit XML namespace', () => {
  const body = `<r:Description xmlns:dc="http://purl.org/dc/elements/1.1/" p:Orientation="6">
    <dc:title><r:Alt><r:li xml:lang="x-default">Café</r:li></r:Alt></dc:title>
  </r:Description>`
  expect(read(body)).toBe(6)
  expect(read(body.replace('xml:lang', 'other:lang'))).toBeUndefined()
  expect(read(body.replace('xml:lang', `xmlns:xml="${tiff}" xml:lang`))).toBeUndefined()
})

it('finds a late orientation after UTF-8 text and similar names at the packet limit', () => {
  const prefix = '\uFEFF<!-- Café, Original, Orientatio -->'
  const body = graph(
    '<r:Description xmlns:q="http://ns.adobe.com/ti&#102;f/1.0/" q:Orientation="&#x36;"/>',
  )
  const packet = encode(
    prefix + ' '.repeat(maxOrientationPacketBytes - encode(prefix + body).length) + body,
  )
  expect(xmpOrientation(packet)).toBe(6)
  expect(xmpOrientation(encode(prefix + body.replace('Orientation', 'Original')))).toBeUndefined()
})

it('ignores other resources, namespace lookalikes and markup inside comments', () => {
  const unrelated = `<!-- <r:Description p:Orientation="3"/> -->
    <r:Description xmlns:p="urn:other" p:Orientation="4"/>
    <r:Description r:about="#thumbnail" p:Orientation="5"/>
    <r:Description xmlns="${tiff}" Orientation="6">
      <Thumbnails><r:Description p:Orientation="7"/></Thumbnails>
    </r:Description>`
  expect(read(unrelated)).toBeUndefined()
  expect(read(`${unrelated}<r:Description p:Orientation="8"/>`)).toBe(8)
})

it('discards ambiguous, malformed and oversized optional metadata', () => {
  const main = '<r:Description p:Orientation="1"/>'
  expect(read(`${main}<r:Description p:Orientation="6"/>`)).toBeUndefined()
  for (const value of ['0', '9', '2.0', '6oops', '<p:Orientation>8</p:Orientation>']) {
    const malformed = `<r:Description><p:Orientation>${value}</p:Orientation></r:Description>`
    expect(read(malformed)).toBeUndefined()
    expect(read(`${main}${malformed}`)).toBeUndefined()
  }
  const packet = graph(main)
  expect(xmpOrientation(encode(`<!DOCTYPE r:RDF>${packet}`))).toBeUndefined()
  expect(xmpOrientation(encode(packet.slice(0, -1)))).toBeUndefined()
  expect(xmpOrientation(Uint8Array.of(...encode(packet), 0xff))).toBeUndefined()
  expect(xmpOrientation(encode(packet.padEnd(maxOrientationPacketBytes)))).toBe(1)
  expect(xmpOrientation(encode(packet.padEnd(maxOrientationPacketBytes + 1)))).toBeUndefined()
})
