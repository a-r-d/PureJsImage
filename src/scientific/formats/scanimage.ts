import { invalidInput, unsupportedOperation } from '../../errors.ts'
import type { ScientificAxisDescriptor } from '../dataset.ts'
import { indexAxis } from '../readers/microscopy-shared.ts'

// ScanImage v4 stores MATLAB-style assignments. Parse literal values only.
// Function handles and expressions in unrelated settings are never evaluated.
const assignments = (text: string) => {
  const fields = new Map<string, string>()
  for (const line of text.split('\n')) {
    const equals = line.indexOf('=')
    if (equals < 1) continue
    const key = line.slice(0, equals).trim()
    if (fields.has(key)) throw invalidInput(`Repeated ScanImage field ${key}`)
    fields.set(key, line.slice(equals + 1).trim())
  }
  return fields
}

const numberValue = (raw: string | undefined, field: string) => {
  if (raw && /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw)) {
    const value = Number(raw)
    if (Number.isFinite(value)) return value
  }
  throw invalidInput(`Invalid ScanImage number in ${field}`)
}

const integer = (fields: Map<string, string>, key: string) => {
  const n = numberValue(fields.get(key), key)
  if (!Number.isSafeInteger(n) || n < 1) throw invalidInput(`Invalid ScanImage ${key}`)
  return n
}

const vector = (raw: string | undefined, field: string) => {
  if (!raw?.startsWith('[') || !raw.endsWith(']')) return [numberValue(raw, field)]
  const body = raw.slice(1, -1).trim()
  if (!body) return []
  return body.split(/[\s;,]+/).map((value) => numberValue(value, field))
}

const enabled = (fields: Map<string, string>, key: string) => {
  const value = fields.get(key)
  if (value === 'true' || value === '1') return true
  if (value === 'false' || value === '0' || value === undefined) return false
  throw invalidInput(`Invalid ScanImage flag ${key}`)
}

const channelNames = (text: string | undefined) => {
  if (!text || text === '{}') return []
  if (!text.startsWith('{') || !text.endsWith('}'))
    throw invalidInput('Invalid ScanImage channel names')
  const values = text.slice(1, -1)
  const entries: string[] = []
  const pattern = /[\s,;]*'((?:[^']|'')*)'/gy
  let offset = 0
  while (offset < values.length) {
    const match = pattern.exec(values)
    if (!match) {
      if (!values.slice(offset).trim()) break
      throw invalidInput('Invalid ScanImage channel name')
    }
    entries.push((match[1] ?? '').replaceAll("''", "'").trim())
    offset = pattern.lastIndex
  }
  return entries
}

const savedChannels = (settings: Map<string, string>) => {
  const field = 'SI.hChannels.channelSave'
  const saved = vector(settings.get(field), field)
  const available = 'SI.hChannels.channelsAvailable'
  const count = settings.has(available) ? integer(settings, available) : 1024
  if (
    !saved.length ||
    saved.length > 1024 ||
    new Set(saved).size !== saved.length ||
    saved.some((channel) => !Number.isSafeInteger(channel) || channel < 1 || channel > count)
  )
    throw invalidInput('Invalid ScanImage saved channels')
  const names = channelNames(settings.get('SI.hChannels.channelName'))
  const entries = saved.map((channel) => ({
    id: String(channel),
    name: names[channel - 1] || `Channel ${channel}`,
  }))
  return { saved, entries }
}

const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const validateRoi = (text: string) => {
  let metadata: unknown
  try {
    metadata = JSON.parse(text)
  } catch {
    throw invalidInput('Invalid ScanImage ROI metadata')
  }
  const groups = object(metadata) ? metadata.RoiGroups : undefined
  const imaging = object(groups) ? groups.imagingRoiGroup : undefined
  const rois = object(imaging) ? imaging.rois : undefined
  if (Array.isArray(rois) && rois.length !== 1)
    throw unsupportedOperation('ScanImage requires one imaging ROI')
  const roi: unknown = Array.isArray(rois) ? rois[0] : rois
  if (!object(roi)) throw invalidInput('Missing ScanImage imaging ROI')
  if (Array.isArray(roi.scanfields) && roi.scanfields.length > 1)
    throw unsupportedOperation('ScanImage requires one rectangular scan field')
}

const fieldAxes = (settings: Map<string, string>, resourceId: string) => {
  const width = integer(settings, 'SI.hRoiManager.pixelsPerLine')
  const height = integer(settings, 'SI.hRoiManager.linesPerFrame')
  const field = 'SI.hRoiManager.imagingFovUm'
  const raw = settings.get(field)
  const fov = raw ? vector(raw, field) : []
  const [left, top, right, top2, right2, bottom, left2, bottom2] = fov
  const x = indexAxis('x', width, 'space')
  const y = indexAxis('y', height, 'space')
  if (
    fov.length !== 8 ||
    left === undefined ||
    right === undefined ||
    top === undefined ||
    bottom === undefined ||
    left !== left2 ||
    right !== right2 ||
    top !== top2 ||
    bottom !== bottom2 ||
    left === right ||
    top === bottom
  )
    return [x, y]
  const axis = (
    base: ScientificAxisDescriptor,
    start: number,
    end: number,
  ): ScientificAxisDescriptor => {
    const step = (end - start) / base.length
    return {
      ...base,
      unit: 'µm',
      coordinates: { type: 'linear', origin: start + step / 2, step },
      calibration: {
        kind: 'derived',
        resourceId,
        locator: field,
        formula: 'pixel center = first edge + (index + 0.5) * span / length',
      },
    }
  }
  return [axis(x, left, right), axis(y, top, bottom)]
}

export const scanImageSettings = (
  software: string,
  roi: string | undefined,
  resourceId: string,
) => {
  const fields = assignments(software)
  if (fields.get('SI.TIFF_FORMAT_VERSION') !== '4')
    throw unsupportedOperation('ScanImage requires TIFF format version 4')
  if (enabled(fields, 'SI.hRoiManager.mroiEnable'))
    throw unsupportedOperation('ScanImage multi-ROI acquisitions are unsupported')
  if (roi) validateRoi(roi)
  const type = fields.get('SI.hRoiManager.scanType')
  if (type !== undefined && type !== "'frame'")
    throw unsupportedOperation('ScanImage requires a rectangular frame scan')
  const stacked = enabled(fields, 'SI.hStackManager.enable')
  const depth = integer(fields, 'SI.hStackManager.actualNumSlices')
  if (
    (!stacked && (depth !== 1 || enabled(fields, 'SI.hFastZ.enable'))) ||
    (stacked &&
      (integer(fields, 'SI.hStackManager.framesPerSlice') !== 1 ||
        integer(fields, 'SI.hStackManager.numFramesPerVolume') !== depth ||
        integer(fields, 'SI.hStackManager.numFramesPerVolumeWithFlyback') !== depth ||
        enabled(fields, 'SI.hFastZ.discardFlybackFrames')))
  )
    throw unsupportedOperation('ScanImage requires one frame per slice and no flyback frames')
  const zField = 'SI.hStackManager.zs'
  const positions = fields.has(zField) ? vector(fields.get(zField), zField) : []
  if (positions.length && positions.length !== depth)
    throw invalidInput('ScanImage Z positions disagree with the slice count')
  const z = indexAxis('z', depth, 'space')
  const zAxis: ScientificAxisDescriptor = positions.length
    ? {
        ...z,
        unit: 'µm',
        coordinates: { type: 'lookup', values: positions },
        calibration: { kind: 'embedded', resourceId, locator: zField },
      }
    : z
  return { ...savedChannels(fields), xyz: [...fieldAxes(fields, resourceId), zAxis], depth }
}

export const scanImageFrame = (text: string) => {
  if (text.trimStart().startsWith('{')) {
    if (/"mroiEnable"\s*:\s*(?:1|true)/.test(text))
      throw unsupportedOperation('ScanImage multi-ROI acquisitions are unsupported')
    throw unsupportedOperation('Legacy ScanImage frame headers are unsupported')
  }
  const fields = assignments(text)
  const time = 'frameTimestamps_sec'
  return {
    number: integer(fields, 'frameNumbers'),
    numberInAcquisition: integer(fields, 'frameNumberAcquisition'),
    acquisition: integer(fields, 'acquisitionNumbers'),
    time: numberValue(fields.get(time), time),
  }
}
