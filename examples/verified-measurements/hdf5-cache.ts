import { deepStrictEqual, strictEqual } from 'node:assert'
import { FileSource } from 'purejsimage'
import { createEvidenceSession, instrumentImageSource } from 'purejsimage/evidence'
import { openHdf5File } from 'purejsimage/scientific/readers/hdf5'

// Each visit reads one uint16 from the test array, in chunk order A B A C B.
const visits = [
  [0, 2, 0],
  [0, 2, 2],
  [0, 2, 1],
  [1, 2, 0],
  [0, 2, 3],
]
const source = await FileSource.open(process.argv[2] ?? 'signal.nxs')
for (const { budget, expectedInflations } of [
  { budget: undefined, expectedInflations: 5 },
  { budget: 11, expectedInflations: 5 },
  { budget: 12, expectedInflations: 5 },
  { budget: 24, expectedInflations: 4 },
  { budget: 36, expectedInflations: 3 },
]) {
  const session = createEvidenceSession({ mode: 'trace' })
  const file = await openHdf5File(instrumentImageSource(source, session.context), {
    evidence: session.context,
    ...(budget === undefined ? {} : { decodedChunkCacheBytes: budget }),
  })
  const values: number[] = []
  try {
    for (const start of visits) {
      const selection = { start, shape: [1, 1, 1] }
      for await (const { data } of file.readDataset('/entry/data/counts', selection)) {
        // readDataset returns file bytes. This fixture uses little-endian uint16.
        values.push(new DataView(data.buffer, data.byteOffset, data.byteLength).getUint16(0, true))
      }
    }
  } finally {
    file.close()
  }
  const report = session.finalize()
  deepStrictEqual(values, [8, 10, 9, 20, 11])
  strictEqual(report.managedMemory.retainedCacheBytes, 0)
  const inflations = report.operations
    .filter((op) => op.operationId === 'hdf5-inflate' && op.phase === 'complete')
    .reduce((total, op) => total + op.count, 0)
  strictEqual(inflations, expectedInflations)
  strictEqual(report.physicalTransfers.cacheHits, visits.length - expectedInflations)
  const evictions = report.events?.filter((e) => e.type === 'cache' && e.action === 'evict').length
  console.log(
    JSON.stringify({
      budget: budget ?? 'off',
      values,
      inflations,
      hits: report.physicalTransfers.cacheHits,
      evictions,
      peakCacheBytes: report.managedMemory.categories['hdf5-decoded-chunks']?.peakBytes ?? 0,
      logicalBytes: report.logicalReads.returnedBytes,
      network: report.physicalTransfers.availability,
    }),
  )
}
