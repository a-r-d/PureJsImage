import { readSentinel1IwRegion, sentinel1Reader } from '../../src/scientific/readers/sentinel1.ts'
import { complexTiff } from './complex-geotiff.ts'
import { slcContext } from './stripmap.ts'

// Three swaths, each with two three-line bursts sharing one azimuth time.
// The measured pixels in each burst reuse the signed complex test strip.
export function iwFixture(xml: string) {
  const encoder = new TextEncoder()
  const files = new Map<string, Uint8Array>()
  let units = '',
    metadata = '',
    objects = ''
  for (const s of [1, 2, 3]) {
    const stem = `s1a-iw${s}-slc-vv-20250304t000000-20250304t000002-000101-002694-00${s}`
    const link = (id: string, rep: string, path: string) => {
      objects += `<dataObject ID="${id}" repID="s1Level1${rep}Schema"><byteStream><fileLocation href="./${path}"/></byteStream></dataObject>`
      if (rep !== 'Measurement')
        metadata += `<metadataObject ID="m${id}"><dataObjectPointer dataObjectID="${id}"/></metadataObject>`
    }
    const image = `measurement/${stem}.tiff`,
      ann = `annotation/${stem}.xml`,
      cal = `annotation/calibration/calibration-${stem}.xml`
    units += `<contentUnit repID="s1Level1MeasurementSchema" dmdID="mc${s} ma${s}"><dataObjectPointer dataObjectID="i${s}"/></contentUnit>`
    link(`i${s}`, 'Measurement', image)
    link(`c${s}`, 'Calibration', cal)
    link(`a${s}`, 'Product', ann)
    const single = complexTiff('int16', true)
    const tiff = new Uint8Array(single.length + 60)
    tiff.set(single)
    tiff.set(single.subarray(single.length - 60), single.length)
    const view = new DataView(tiff.buffer)
    view.setUint16(8, 11, true)
    view.setUint32(142, 0, true)
    view.setUint32(30, 6, true)
    view.setUint32(102, 6, true)
    view.setUint32(114, 120, true)
    files.set(image, tiff)
    const text = xml
      .replace('IW2', `IW${s}`)
      .replace('005</imageNumber>', `00${s}</imageNumber>`)
      .replace('<numberOfLines>4', '<numberOfLines>6')
      .replace('<numberOfSamples>6', '<numberOfSamples>5')
      .replace('<linesPerBurst>2', '<linesPerBurst>3')
      .replace('<samplesPerBurst>6', '<samplesPerBurst>5')
      .replace('00.950000', '01.000000')
      .replace(/Sample count="2">[^<]+/gu, 'Sample count="3">0 0 0')
      .replaceAll('lastValidSample count="3">0 0 0', 'lastValidSample count="3">4 4 4')
      .replace('firstValidSample count="3">0 0 0', 'firstValidSample count="3">2 0 0')
    files.set(ann, encoder.encode(text))
    const header = text.slice(text.indexOf('<adsHeader>'), text.indexOf('</adsHeader>') + 12)
    const rows = [0, 2]
      .map(
        (i) =>
          `<calibrationVector><azimuthTime>2025-03-04T00:00:0${i}.000000</azimuthTime><line>${i * 2}</line><pixel count="2">0 4</pixel><sigmaNought count="2">${2 + i} ${6 + i}</sigmaNought><betaNought count="2">2 2</betaNought><gamma count="2">4 4</gamma></calibrationVector>`,
      )
      .join('')
    files.set(
      cal,
      encoder.encode(
        `<calibration>${header}<calibrationVectorList count="2">${rows}</calibrationVectorList></calibration>`,
      ),
    )
  }
  files.set(
    'manifest.safe',
    encoder.encode(`<XFDU version="esa/safe/sentinel-1.0/sentinel-1/sar/level-1/slc/standard/iwsp">
 <informationPackageMap><contentUnit>${units}</contentUnit></informationPackageMap><metadataSection>
 <metadataObject ID="generalProductInformation"><metadataWrap><xmlData><standAloneProductInformation>
 <productType>SLC</productType><missionDataTakeID>9876</missionDataTakeID><transmitterReceiverPolarisation>VV</transmitterReceiverPolarisation>
 </standAloneProductInformation></xmlData></metadataWrap></metadataObject>
 <metadataObject ID="platform"><metadataWrap><xmlData><platform><familyName>SENTINEL-1</familyName><number>A</number></platform></xmlData></metadataWrap></metadataObject>
 <metadataObject ID="acquisitionPeriod"><metadataWrap><xmlData><acquisitionPeriod>
 <startTime>2025-03-04T00:00:00.000000</startTime><stopTime>2025-03-04T00:00:02.000000</stopTime>
 </acquisitionPeriod></xmlData></metadataWrap></metadataObject>${metadata}</metadataSection><dataObjectSection>${objects}</dataObjectSection></XFDU>`),
  )
  return files
}

export async function iwExample(xml: string) {
  const doc = await sentinel1Reader.open(slcContext(iwFixture(xml)))
  const ds = await doc.openDataset('IW2-VV')
  const data = await readSentinel1IwRegion(ds, { x: 1, y: 1, width: 2, height: 3 })
  return {
    ids: doc.datasets.map((d) => d.id),
    lines: Array.from(data.sourceLines),
    iq: Array.from(data.iq),
    power: Array.from(data.sigma0),
  }
}
