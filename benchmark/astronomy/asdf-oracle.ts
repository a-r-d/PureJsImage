// Run with an isolated Python environment containing asdf, lz4 and numpy on PATH.
import { execFileSync } from 'node:child_process'
import { encodeAsdf } from '../../src/scientific/writers/asdf.ts'

const arrays = [
  {
    name: 'image',
    shape: [2, 3],
    values: new Float64Array([0, -0, 123.4, NaN, Infinity, -Infinity]),
  },
  { name: 'spectrum', shape: [2], values: new BigUint64Array([1n, 2n ** 64n - 1n]) },
]
const files = []
for (const compression of ['raw', 'zlib'] as const)
  files.push(Buffer.from(await encodeAsdf({ compression, arrays })).toString('base64'))

const oracle = String.raw`
import sys, asdf, numpy as np, json, tempfile, io, hashlib, lz4
from base64 import b64decode
from pathlib import Path
def digest(b):
    return hashlib.sha256(b).hexdigest()
encoded = []
for text in json.load(sys.stdin):
    data = b64decode(text)
    with asdf.open(io.BytesIO(data), validate_checksums=True) as af:
        image = af['image'][:]
        np.testing.assert_array_equal(image, [[0.,-0.,123.4],[np.nan,np.inf,-np.inf]])
        assert np.signbit(image[0,1]) and not np.signbit(image[0,0])
        np.testing.assert_array_equal(af['spectrum'][:], np.array([1, 2**64-1], dtype=np.uint64))
    encoded.append(digest(data))
with tempfile.TemporaryDirectory() as temp:
    dest = Path(sys.argv[1]) if sys.argv[1] else Path(temp)
    a = np.arange(12*19, dtype='<i2').reshape(12,19)
    b = np.arange(8, dtype='>f8')
    cases = []
    for mode in ['zlib','bzp2','lz4','external']:
        path = dest / (mode+'.asdf')
        doc = asdf.AsdfFile({'arr':a, 'f':b} if mode!='external' else {'arr':a})
        doc.write_to(path, all_array_storage='external' if mode=='external' else 'internal',
                     all_array_compression=None if mode=='external' else mode, include_block_index=False)
        cases.append(path)
        if mode=='external':
            cases.append(dest/'external0000.asdf')
    path = dest/'views.asdf'
    asdf.AsdfFile({'arr':a, 'f':b}).write_to(path, include_block_index=False)
    # Add view records explicitly. Python's writer can compact non-contiguous arrays.
    extra = b"""sample: !core/ndarray-1.1.0
  source: 0
  datatype: int16
  byteorder: little
  shape: [3, 7]
  offset: 144
  strides: [76, -4]
reverse: !core/ndarray-1.1.0
  source: 1
  datatype: float64
  byteorder: big
  shape: [4]
  offset: 40
  strides: [-8]
"""
    path.write_bytes(path.read_bytes().replace(b'...\n', extra+b'...\n', 1))
    with asdf.open(path) as af:
        np.testing.assert_array_equal(af['sample'][:], a[3:9:2,15:2:-2])
        np.testing.assert_array_equal(af['reverse'][:], b[5:1:-1])
    cases.append(path)
    print(json.dumps({'asdf':asdf.__version__, 'numpy':np.__version__, 'lz4':lz4.__version__,
                      'writerSha256':encoded, 'fixtures':{p.name:digest(p.read_bytes()) for p in cases}}, indent=2))
`
const fixtures = 'tests/fixtures/asdf'
const result = execFileSync(
  'python3',
  ['-c', oracle, process.argv.includes('--write') ? fixtures : ''],
  { input: JSON.stringify(files) },
)
process.stdout.write(result)
